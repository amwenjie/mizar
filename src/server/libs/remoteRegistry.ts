import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { registerRemoteComponent } from "../../iso/libs/remoteLoaders.js";
import type { IRemoteDescriptor } from "../../iso/libs/remoteDescriptor.js";
import getLogger from "../utils/logger.js";
import { createHostShareScope, executeRemoteServerModule } from "./remoteSandbox.js";

const logger = getLogger().getLogger("server/libs/remoteRegistry");
const hostRequire = createRequire(import.meta.url);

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
    /** Expose names reported by the remote bundle. */
    exposing?: string[];
    /** Uniform browser/server contract for this remote. */
    descriptor?: IRemoteDescriptor;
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
        // A pre-resolved manifest may still be supplied by config; only network
        // fetching is disabled.
        return config.manifest;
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
        logger.debug("remote manifest skipped", config.name, url, e instanceof Error ? e.message : String(e));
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

/**
 * Resolve a standard container protocol (init/get) into the internal expose
 * object. The legacy CJS factory is handled separately by the caller.
 */
async function resolveRemoteContainer(
    container: any,
    exposeNames: string[],
    name: string,
): Promise<any> {
    if (typeof container.init === "function") {
        try {
            await container.init(createHostShareScope());
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            if (!/already initialized/i.test(message)) {
                throw e;
            }
        }
    }
    if (typeof container.get !== "function") {
        throw new Error(`remote ${name} server container has no get() protocol`);
    }
    const remote: any = {
        __contractVersion: container.__contractVersion,
        __peerVersions: container.__peerVersions,
    };
    for (const expose of exposeNames) {
        let factoryOrModule: any;
        try {
            factoryOrModule = await container.get(`./${expose}`);
        } catch (e) {
            // Some containers expose names without the "./" prefix.
            factoryOrModule = await container.get(expose);
        }
        const moduleValue = typeof factoryOrModule === "function"
            ? factoryOrModule()
            : factoryOrModule;
        let component: any;
        let getInitialData: any;
        if (moduleValue && typeof moduleValue === "object" && "Component" in moduleValue) {
            // mizar's generated container expose: { Component, getInitialData }.
            component = moduleValue.Component;
            getInitialData = moduleValue.getInitialData;
        } else {
            // Standard MF module namespace: { default: Component }.
            component = moduleValue && moduleValue.default !== undefined
                ? moduleValue.default
                : moduleValue;
            getInitialData = (moduleValue && moduleValue.getInitialData)
                || (component && component.getInitialData);
        }
        remote[expose] = {
            Component: component,
            getInitialData,
        };
    }
    return remote;
}

function createRemoteDescriptor(
    config: IRemoteServerConfig,
    manifest: IRemoteManifest | undefined,
    remote: any,
    serverUrl: string,
    network: string[],
): IRemoteDescriptor {
    const exposeNames = new Set<string>([
        ...Object.keys(manifest?.client?.exposes || {}),
        ...Object.keys(remote || {}).filter(key => !key.startsWith("__")),
    ]);
    const exposes: IRemoteDescriptor["exposes"] = {};
    for (const expose of exposeNames) {
        const assets = manifest?.client?.exposes?.[expose];
        exposes[expose] = {
            moduleId: `${config.name}/${expose}`,
            client: {
                entry: config.browserEntry,
                js: assets?.js,
                css: assets?.css,
            },
            server: {
                entry: serverUrl,
                integrity: manifest?.server?.checksum || config.checksum,
            },
        };
    }
    return {
        name: config.name,
        origin: config.browserBase || "",
        exposes,
        capabilities: {
            // Empty modules = framework host-module allowlist.
            modules: [],
            network,
            cookies: "origin",
        },
        contract: {
            version: config.contractVersion || manifest?.contractVersion || "1.0.0",
            peer: manifest?.peerVersions,
        },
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
        const allowedOrigins = Array.from(new Set([
            config.nodeBase,
            config.browserBase,
            (() => {
                try {
                    return new URL(config.server).origin;
                } catch {
                    return "";
                }
            })(),
        ].filter(Boolean) as string[]));
        const sandbox = executeRemoteServerModule({
            name: config.name,
            code,
            timeout,
            allowedOrigins,
        });
        const exported = sandbox.exported;
        const candidate = exported && exported.default !== undefined
            ? exported.default
            : exported;
        const exposeNames = Object.keys(manifest?.client?.exposes || {});
        if (!candidate || typeof candidate.get !== "function") {
            throw new Error(
                `remote ${config.name} server container must implement init()/get(); `
                + "legacy createRemote(hostRequire) factories were removed in v3.",
            );
        }
        // Standard container protocol: init(shareScope)/get("./expose").
        const remote = await resolveRemoteContainer(candidate, exposeNames, config.name);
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
        const exposing = Object.keys(remote).filter(key => !key.startsWith("__"));
        const descriptor = createRemoteDescriptor(config, manifest, remote, serverUrl, allowedOrigins);
        const result: IRemoteModule = {
            status: "ready",
            name: config.name,
            url: serverUrl,
            module: remote,
            checkedAt: Date.now(),
            manifest,
            descriptor,
            loadMs: Date.now() - startedAt,
            attempts,
            exposing,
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
        const message = e instanceof Error ? e.message : String(e);
        // A failed probe must never take a healthy remote offline: keep the
        // last known good module and let a later request probe again.
        if (previous && previous.status === "ready" && previous.module) {
            const kept: IRemoteModule = {
                ...previous,
                error: message,
                checkedAt: Date.now(),
                attempts,
            };
            registry.set(config.name, kept);
            logger.warn("remote refresh failed, keeping last good", config.name, message);
            return kept;
        }
        const now = Date.now();
        const result: IRemoteModule = {
            status: "offline",
            name: config.name,
            url: config.server,
            error: message,
            checkedAt: now,
            loadMs: now - startedAt,
            attempts,
        };
        registry.set(config.name, result);
        logger.error("remote offline", config.name, config.server, message);
        return result;
    }
}

/**
 * Initial load only. There is deliberately no background retry: remote
 * convergence belongs to a request, not to a forever-running timer.
 */
export async function loadRemotes(configs: IRemoteServerConfig[]): Promise<IRemoteModule[]> {
    return Promise.all(configs.map(loadRemote));
}

/**
 * Request-scoped lookup. A ready remote is returned immediately; a failed one
 * gets up to `attempts` probes inside this request only. The shared registry is
 * the cross-request truth, and `refreshing` single-flights concurrent probes.
 */
export async function ensureRemote(
    name: string,
    options: { attempts?: number } = {},
): Promise<IRemoteModule | undefined> {
    const config = remoteConfigs.get(name);
    if (!config) {
        return registry.get(name);
    }
    const maxAttempts = Math.max(1, Math.min(options.attempts ?? 1, 10));
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const existing = registry.get(name);
        if (existing && existing.status === "ready") {
            return existing;
        }
        const inFlight = refreshing.get(name);
        if (inFlight) {
            const result = await inFlight;
            if (result && result.status === "ready") {
                return result;
            }
            continue;
        }
        const probe = loadRemote(config).finally(() => refreshing.delete(name));
        refreshing.set(name, probe);
        const result = await probe;
        if (result && result.status === "ready") {
            return result;
        }
    }
    return registry.get(name);
}

export async function ensureRemotes(
    names?: string[],
    options: { attempts?: number } = {},
): Promise<IRemoteModule[]> {
    const targets = names || Array.from(remoteConfigs.keys());
    return Promise.all(targets.map(name => ensureRemote(name, options)))
        .then(items => items.filter(Boolean) as IRemoteModule[]);
}

export function getRemote(name: string): IRemoteModule | undefined {
    return registry.get(name);
}

export function getRemoteDescriptor(name: string): IRemoteDescriptor | undefined {
    return registry.get(name)?.descriptor;
}

export function listRemoteDescriptors(): IRemoteDescriptor[] {
    return Array.from(registry.values())
        .map(item => item.descriptor)
        .filter(Boolean) as IRemoteDescriptor[];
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
    }));
}
