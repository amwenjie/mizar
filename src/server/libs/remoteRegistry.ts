import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import vm from "node:vm";
import * as ReactModule from "react";
import * as ReactDomModule from "react-dom";
import * as ReactDomClientModule from "react-dom/client";
import * as ReactDomServerModule from "react-dom/server";
import * as ReactJsxRuntime from "react/jsx-runtime";
import * as ReactJsxDevRuntime from "react/jsx-dev-runtime";
import * as ReactReduxModule from "react-redux";
import * as ReduxModule from "redux";
import * as ReactRouterModule from "react-router";
import * as ReactRouterDomModule from "react-router-dom";
import { registerRemoteComponent } from "../../iso/libs/remoteLoaders.js";
import getLogger from "../utils/logger.js";

const logger = getLogger().getLogger("server/libs/remoteRegistry");
const hostRequire = createRequire(import.meta.url);

/**
 * Host module instances injected into a remote server bundle's `require`.
 *
 * React itself is CJS-only, but react-redux (and redux) ship separate ESM/CJS
 * entry points: `createRequire("react-redux")` would hand the remote a SECOND
 * module instance, hence a different ReactReduxContext than the host Provider.
 * Remote `connect()` would then never see the host store. Always reuse the
 * namespaces the host server bundle already imported.
 */
const HOST_MODULES: Record<string, any> = {
    "react": ReactModule,
    "react-dom": ReactDomModule,
    "react-dom/client": ReactDomClientModule,
    "react-dom/server": ReactDomServerModule,
    "react/jsx-runtime": ReactJsxRuntime,
    "react/jsx-dev-runtime": ReactJsxDevRuntime,
    "react-redux": ReactReduxModule,
    "redux": ReduxModule,
    "react-router": ReactRouterModule,
    "react-router-dom": ReactRouterDomModule,
};

export interface IRemoteExposeAssets {
    js?: string[];
    css?: string[];
}

export interface IRemoteManifest {
    name?: string;
    version?: string;
    contractVersion?: string;
    /** Browser-facing root of the remote's client assets. */
    publicPath?: string;
    /** Container format; classic uses a script/global, esm uses dynamic import. */
    format?: "classic" | "esm";
    client?: {
        entry?: string;
        exposes?: Record<string, IRemoteExposeAssets>;
    };
    server?: {
        entry?: string;
        checksum?: string;
        size?: number;
    };
    peerVersions?: Record<string, string>;
    builtAt?: string;
}

export interface IRemoteServerConfig {
    name: string;
    /** Server entry URL, as fetched by Node. */
    server: string;
    /** true when serverUrl was explicitly configured (never overridden by a manifest). */
    serverExplicit?: boolean;
    /** Browser entry URL from federation.remotes (localhost stays localhost). */
    browserEntry?: string;
    /** Browser origin of the entry (CSP / URL resolution). */
    browserBase?: string;
    /** Node origin of the entry (localhost -> 127.0.0.1). */
    nodeBase?: string;
    /** Manifest URL used by Node. */
    manifestUrl?: string;
    /** Pre-fetched manifest (resolved by remotesConfig at startup). */
    manifest?: IRemoteManifest;
    timeout?: number;
    contractVersion?: string;
    /** Optional host allowlist; if set, the serverUrl hostname must match. */
    allowedHosts?: string[];
    /** Background revalidation interval for a ready remote. Default 30000. */
    revalidate?: number;
    /** Base URL for the remote's own data API; host-scoped fetch uses it. */
    apiBase?: string;
    /** Optional override; otherwise comes from the manifest. */
    cssUrl?: string;
    /** false disables manifest fetching entirely (legacy config). */
    manifestEnabled?: boolean;
    /** Optional SHA-256 checksum of the server entry source (manifest wins). */
    checksum?: string;
    dataTimeout?: number;
    maxDataSize?: number;
}

export interface IRemoteModule {
    status: "ready" | "offline";
    name: string;
    url: string;
    module?: any;
    error?: string;
    checkedAt?: number;
    manifest?: IRemoteManifest;
    /** Duration of the last load attempt in ms (load + evaluate). */
    loadMs?: number;
    /** Number of load attempts since process start. */
    attempts?: number;
    /** Earliest time (ms) a known-offline remote is retried again. */
    nextRetryAt?: number;
    /** Expose names reported by the remote bundle. */
    exposing?: string[];
}

export interface IRemoteLoadOptions {
    retry?: false | { attempts?: number; delayMs?: number };
    /** Called after each retry round so the caller can refresh derived caches. */
    onRetry?: (modules: IRemoteModule[]) => void;
}

// Keep the registry on globalThis: server index and server/apis are separate
// bundles, but they must share the same remote modules.
const REGISTRY_KEY = "__MIZAR_REMOTE_REGISTRY__";
const globalStore = globalThis as any;
const registry: Map<string, IRemoteModule> = globalStore[REGISTRY_KEY]
    || (globalStore[REGISTRY_KEY] = new Map<string, IRemoteModule>());
const CONFIGS_KEY = "__MIZAR_REMOTE_CONFIGS__";
const remoteConfigs: Map<string, IRemoteServerConfig> = globalStore[CONFIGS_KEY]
    || (globalStore[CONFIGS_KEY] = new Map<string, IRemoteServerConfig>());
const REFRESHING_KEY = "__MIZAR_REMOTE_REFRESHING__";
const refreshing: Map<string, Promise<IRemoteModule>> = globalStore[REFRESHING_KEY]
    || (globalStore[REFRESHING_KEY] = new Map<string, Promise<IRemoteModule>>());

function withTimeout<T>(promise: Promise<T>, timeout: number, label = "remote load"): Promise<T> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label} timeout after ${timeout}ms`)), timeout);
        timer.unref?.();
        promise.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error) => {
                clearTimeout(timer);
                reject(error);
            },
        );
    });
}

function getManifestUrl(config: IRemoteServerConfig): string | null {
    if (config.manifestUrl) {
        return config.manifestUrl;
    }
    if (!/\.js($|\?)/.test(config.server)) {
        return null;
    }
    return config.server.replace(/\.js($|\?)/, ".manifest.json$1");
}

async function fetchManifest(config: IRemoteServerConfig, timeout: number): Promise<IRemoteManifest | undefined> {
    if (config.manifestEnabled === false) {
        return undefined;
    }
    const url = getManifestUrl(config);
    if (!url) {
        return config.manifest;
    }
    try {
        const response = await withTimeout(fetch(url), timeout, "remote manifest");
        if (!response.ok) {
            logger.debug("remote manifest unavailable", config.name, url, response.status);
            return config.manifest;
        }
        const manifest = await withTimeout(response.json(), timeout, "remote manifest body");
        logger.debug("remote manifest loaded", config.name, url);
        return manifest as IRemoteManifest;
    } catch (e) {
        logger.debug("remote manifest skipped", config.name, url, e.message);
        return config.manifest;
    }
}

function majorOf(versionSpec?: string): number | null {
    if (!versionSpec) {
        return null;
    }
    const matched = /(\d+)/.exec(String(versionSpec));
    return matched ? Number(matched[1]) : null;
}

function getHostMajor(moduleId: string): number | null {
    try {
        const packageJson = hostRequire(`${moduleId}/package.json`);
        return majorOf(packageJson.version);
    } catch {
        return null;
    }
}

/**
 * React/Redux singleton validation without a second module instance: the remote
 * receives the host's require, and declares the peer ranges it was built for.
 * A major mismatch would produce "invalid hook call" far away from the cause, so
 * it is reported here instead.
 */
function validatePeerVersions(name: string, remote: any): void {
    const peers: Record<string, string> = remote?.__peerVersions || {};
    const mismatches: string[] = [];
    for (const [moduleId, range] of Object.entries(peers)) {
        const remoteMajor = majorOf(range);
        const hostMajor = getHostMajor(moduleId);
        if (remoteMajor !== null && hostMajor !== null && remoteMajor !== hostMajor) {
            mismatches.push(`${moduleId}: remote wants ${range}, host has ${hostMajor}.x`);
        }
    }
    if (mismatches.length > 0) {
        throw new Error(`remote ${name} peer mismatch: ${mismatches.join("; ")}`);
    }
}

function createRestrictedRequire(name: string) {
    return (id: string) => {
        const hostModule = HOST_MODULES[id];
        if (!hostModule) {
            throw new Error(`remote ${name} server entry cannot require "${id}"`);
        }
        return hostModule;
    };
}

/**
 * M1 runtime loader: fetch a remote server entry over URL/IP, evaluate it in a
 * context whose require is restricted to React/Redux singletons, and cache the
 * factory result. A remote failure never blocks host startup.
 */
export async function loadRemote(config: IRemoteServerConfig): Promise<IRemoteModule> {
    const timeout = config.timeout || 3000;
    const startedAt = Date.now();
    const previous = registry.get(config.name);
    const attempts = (previous?.attempts || 0) + 1;
    remoteConfigs.set(config.name, config);
    try {
        if (config.allowedHosts && config.allowedHosts.length > 0) {
            const hostname = new URL(config.server).hostname;
            if (!config.allowedHosts.includes(hostname)) {
                throw new Error(`remote host not allowed: ${hostname}`);
            }
        }
        const manifest = await fetchManifest(config, timeout);
        if (manifest) {
            // Keep the resolved truth for later cache rebuilds (manifests may
            // arrive after the host started).
            config.manifest = manifest;
        }
        // A manifest that was unavailable at startup may appear later (the host
        // and remotes usually boot together). Re-derive the server entry from it
        // unless the user configured serverUrl explicitly.
        let serverUrl = config.server;
        if (!config.serverExplicit && manifest?.server?.entry && config.manifestUrl) {
            serverUrl = new URL(manifest.server.entry, config.manifestUrl).href;
            config.server = serverUrl;
            remoteConfigs.set(config.name, config);
        }
        const response = await withTimeout(fetch(serverUrl), timeout, "remote server entry");
        if (!response.ok) {
            throw new Error(`remote server entry HTTP ${response.status}`);
        }
        const code = await withTimeout(response.text(), timeout, "remote server entry body");
        // The manifest is remote-owned truth; config.checksum is the fallback for
        // remotes that do not publish a manifest.
        const expectedChecksum = manifest?.server?.checksum || config.checksum;
        if (expectedChecksum) {
            const actual = createHash("sha256").update(code).digest("hex");
            if (actual !== expectedChecksum) {
                throw new Error(
                    `remote checksum mismatch: expected ${expectedChecksum}, got ${actual}`
                    + (manifest?.server?.checksum ? " (from manifest)" : ""),
                );
            }
        }
        const sandbox = {
            module: { exports: {} as any },
            exports: {},
            require: createRestrictedRequire(config.name),
            console,
            setTimeout,
            clearTimeout,
            setImmediate,
            clearImmediate,
            URL,
            Buffer,
            process,
            global,
            globalThis,
        };
        sandbox.exports = sandbox.module.exports;
        const context = vm.createContext(sandbox);
        vm.runInContext(code, context, { timeout, filename: `${config.name}-ssr_server.js` });
        const exported = (sandbox.module as any).exports;
        const factory = typeof exported === "function"
            ? exported
            : (exported && typeof exported.default === "function" ? exported.default : null);
        const remote = factory
            ? factory((sandbox as any).require)
            : exported;
        if (!remote || typeof remote !== "object") {
            throw new Error("remote server entry is not a factory or an expose object");
        }
        const expectedContract = config.contractVersion || manifest?.contractVersion;
        if (expectedContract
            && remote.__contractVersion
            && remote.__contractVersion !== expectedContract) {
            throw new Error(
                `remote contract mismatch: expected ${expectedContract}, got ${remote.__contractVersion}`,
            );
        }
        validatePeerVersions(config.name, remote);
        const result: IRemoteModule = {
            status: "ready",
            name: config.name,
            url: serverUrl,
            module: remote,
            checkedAt: Date.now(),
            manifest,
            loadMs: Date.now() - startedAt,
            attempts,
            exposing: Object.keys(remote).filter(key => !key.startsWith("__")),
        };
        registry.set(config.name, result);
        // Register into the shared registry read by the server side of
        // <RemoteBoundary />. Doing it here (not only at bootstrap) means a
        // remote that becomes ready through a retry is immediately usable.
        const exposes = Object.keys(manifest?.client?.exposes || {})
            .concat(Object.keys(remote).filter(key => !key.startsWith("__")));
        for (const expose of new Set(exposes)) {
            const value = remote[expose];
            const component = value && (value.Component || value.default);
            if (component) {
                registerRemoteComponent(`${config.name}/${expose}`, component);
            }
        }
        logger.info("remote ready", config.name, config.server, `${result.loadMs}ms`);
        return result;
    } catch (e) {
        // A failed BACKGROUND refresh must not take a healthy remote offline:
        // keep the last known good module and retry after the next TTL.
        if (previous && previous.status === "ready" && previous.module) {
            const kept: IRemoteModule = {
                ...previous,
                error: e.message,
                checkedAt: Date.now(),
                attempts,
            };
            registry.set(config.name, kept);
            logger.warn("remote refresh failed, keeping last good", config.name, e.message);
            return kept;
        }
        const now = Date.now();
        const baseRetry = config.revalidate ?? 30000;
        // Known-offline fast path: do not hit the network on every request.
        // Backoff grows up to 60s so a long outage costs almost nothing.
        const retryBase = Math.min(Math.max(baseRetry, 1000), 5000);
        const retryDelay = Math.min(retryBase * Math.pow(2, Math.min(attempts - 1, 4)), 60000);
        const result: IRemoteModule = {
            status: "offline",
            name: config.name,
            url: config.server,
            error: e.message,
            checkedAt: now,
            loadMs: now - startedAt,
            attempts,
            nextRetryAt: now + retryDelay,
        };
        registry.set(config.name, result);
        logger.error("remote offline", config.name, config.server, e.message);
        return result;
    }
}

/**
 * Load all remotes. Offline entries are retried in the background (bounded,
 * unref'd timers) so a host that boots before its remotes converges without a
 * restart and without blocking startup.
 */
export async function loadRemotes(
    configs: IRemoteServerConfig[],
    options: IRemoteLoadOptions = {},
): Promise<IRemoteModule[]> {
    const results = await Promise.all(configs.map(loadRemote));
    const retry = options.retry === false ? false : (options.retry || {});
    if (retry !== false) {
        const attempts = Math.max(1, retry.attempts ?? 3);
        const delayMs = Math.max(50, retry.delayMs ?? 1500);
        const pending = new Set(results.filter(item => item.status !== "ready").map(item => item.name));
        for (const name of Array.from(pending)) {
            if (!remoteConfigs.has(name)) {
                pending.delete(name);
            }
        }
        if (pending.size > 0) {
            logger.info("remote retry scheduled", Array.from(pending).join(","), `attempts=${attempts} delay=${delayMs}ms`);
            let round = 0;
            const tick = async () => {
                round += 1;
                await Promise.all(Array.from(pending).map(async (name) => {
                    // Background convergence must bypass the known-offline fast fail.
                    const module = await ensureRemote(name, { force: true });
                    if (module && module.status === "ready") {
                        pending.delete(name);
                    }
                }));
                options.onRetry?.(Array.from(registry.values()));
                if (pending.size > 0 && round < attempts) {
                    const timer = setTimeout(tick, delayMs * round);
                    timer.unref?.();
                } else if (pending.size > 0) {
                    logger.warn("remote still offline after retries", Array.from(pending).join(","));
                } else {
                    logger.info("remote retry converged", `round=${round}`);
                }
            };
            const timer = setTimeout(tick, delayMs);
            timer.unref?.();
        }
    }
    return results;
}

/**
 * Request-path lookup. A ready remote is returned immediately; when its TTL
 * expired the refresh happens in the background, never on the response path.
 * An offline remote is retried (awaited) so a recovered remote converges.
 */
export async function ensureRemote(
    name: string,
    options: { force?: boolean } = {},
): Promise<IRemoteModule | undefined> {
    const existing = registry.get(name);
    const config = remoteConfigs.get(name);
    if (!config) {
        return existing;
    }
    if (existing && existing.status === "ready") {
        const ttl = config.revalidate ?? 30000;
        if (Date.now() - (existing.checkedAt || 0) >= ttl && !refreshing.has(name)) {
            const refresh = loadRemote(config).finally(() => refreshing.delete(name));
            refreshing.set(name, refresh);
            refresh.catch(() => undefined);
        }
        return existing;
    }
    // Known-offline fast fail: a request should not wait for another network
    // timeout before the retry time has arrived. Startup retries pass force:true.
    if (existing && existing.status === "offline"
        && !options.force
        && (existing.nextRetryAt || 0) > Date.now()) {
        return existing;
    }
    if (refreshing.has(name)) {
        return refreshing.get(name);
    }
    // Single-flight the probe after backoff too: a burst of requests must not
    // each open their own network attempt at the same moment.
    const probe = loadRemote(config).finally(() => refreshing.delete(name));
    refreshing.set(name, probe);
    return probe;
}

export async function ensureRemotes(names?: string[]): Promise<IRemoteModule[]> {
    const targets = names || Array.from(remoteConfigs.keys());
    return Promise.all(targets.map(name => ensureRemote(name)))
        .then(items => items.filter(Boolean) as IRemoteModule[]);
}

export function getRemote(name: string): IRemoteModule | undefined {
    return registry.get(name);
}

export function getRemoteConfig(name: string): IRemoteServerConfig | undefined {
    return remoteConfigs.get(name);
}

export function getRemoteConfigs(): IRemoteServerConfig[] {
    return Array.from(remoteConfigs.values());
}

export function listRemotes(): IRemoteModule[] {
    return Array.from(registry.values());
}

export function registerRemote(config: IRemoteServerConfig): void {
    remoteConfigs.set(config.name, config);
}

/**
 * Component of one expose, used by the server-side RemoteBoundary. The browser
 * uses the runtime container loader instead.
 */
export function getRemoteExposeComponent(remoteName: string, exposeName: string): any {
    const remote = registry.get(remoteName);
    if (!remote || remote.status !== "ready" || !remote.module) {
        return undefined;
    }
    const expose = remote.module[exposeName];
    return expose && (expose.Component || expose.default);
}

function findExpose(module: any, expose?: string): any {
    if (!module) {
        return undefined;
    }
    if (expose && module[expose]) {
        return module[expose];
    }
    return Object.values(module)
        .find((item: any) => item && typeof item === "object" && typeof item.getInitialData === "function");
}

/**
 * Call a remote data loader with the framework's timeout / isolation rules.
 */
export async function getRemoteInitialData(
    name: string,
    remoteFetch: any,
    options: { params?: any; query?: any; body?: any; expose?: string } = {},
    config: { timeout?: number; maxBytes?: number } = {},
): Promise<any> {
    const remote = await ensureRemote(name);
    if (!remote || remote.status !== "ready" || !remote.module) {
        const error: any = new Error(`remote ${name} offline: ${remote?.error || "not registered"}`);
        error.code = "REMOTE_OFFLINE";
        error.retryAfterMs = Math.max(0, (remote?.nextRetryAt || 0) - Date.now());
        throw error;
    }
    const expose = findExpose(remote.module, options.expose);
    if (!expose || typeof expose.getInitialData !== "function") {
        const error: any = new Error(`remote ${name} has no getInitialData`);
        error.code = "REMOTE_NO_LOADER";
        throw error;
    }
    const remoteConfig = remoteConfigs.get(name);
    const timeout = config.timeout || remoteConfig?.dataTimeout || 3000;
    const maxBytes = config.maxBytes || remoteConfig?.maxDataSize || 1024 * 1024;
    const data = await withTimeout(
        Promise.resolve(expose.getInitialData(remoteFetch, {
            params: options.params || {},
            query: options.query || {},
            body: options.body || {},
        })),
        timeout,
        `remote ${name} getInitialData`,
    );
    if (data !== undefined && data !== null) {
        let serialized: string;
        try {
            serialized = JSON.stringify(data);
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            const error: any = new Error(`remote ${name} data is not JSON serializable: ${message}`);
            error.code = "REMOTE_DATA_INVALID";
            throw error;
        }
        if (serialized.length > maxBytes) {
            const error: any = new Error(`remote ${name} data exceeds ${maxBytes} bytes (${serialized.length})`);
            error.code = "REMOTE_DATA_TOO_LARGE";
            throw error;
        }
    }
    return data;
}

/**
 * Public status snapshot for health endpoints. Never exposes the module code.
 */
export function getRemoteStatus(): Array<{
    name: string;
    status: "ready" | "offline";
    url: string;
    error?: string;
    loadMs?: number;
    attempts?: number;
    contractVersion?: string;
    checkedAt?: number;
    exposing?: string[];
    nextRetryAt?: number;
}> {
    return Array.from(registry.values()).map(item => ({
        name: item.name,
        status: item.status,
        url: item.url,
        error: item.error,
        loadMs: item.loadMs,
        attempts: item.attempts,
        contractVersion: item.module?.__contractVersion || item.manifest?.contractVersion,
        checkedAt: item.checkedAt,
        exposing: item.exposing,
        nextRetryAt: item.nextRetryAt,
    }));
}
