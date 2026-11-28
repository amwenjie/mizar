import fs from "fs-extra";
import path from "node:path";
import getLogger from "../utils/logger.js";
import {
    getRemoteConfigs,
    loadRemotes,
    type IRemoteManifest,
    type IRemoteModule,
    type IRemoteServerConfig,
} from "./remoteRegistry.js";

const logger = getLogger().getLogger("server/libs/remotesConfig");

export interface IRemoteFederationEntry {
    /** Browser remote container: "name@http://host/.../name_remote.js". */
    client?: string;
    /** Server entry URL (explicit override). */
    serverUrl?: string;
    /** Legacy expose names; the manifest is authoritative when present. */
    modules?: string[];
    contractVersion?: string;
    allowedHosts?: string[];
    revalidate?: number;
    apiBase?: string;
    cssUrl?: string;
    timeout?: number;
    dataTimeout?: number;
    maxDataSize?: number;
    manifest?: boolean;
    manifestUrl?: string;
    checksum?: string;
    ssr?: boolean;
    [key: string]: any;
}

export interface IPublicRemoteExpose {
    css: string[];
}

export interface IPublicRemote {
    name?: string;
    /** Browser-reachable origin of the remote, for remote-owned data calls. */
    apiBase?: string;
    /** "classic" (default) or "esm". */
    format?: "classic" | "esm";
    entry: string;
    exposes: Record<string, IPublicRemoteExpose>;
}

export interface ICspSources {
    script: string[];
    style: string[];
    connect: string[];
    font: string[];
}

function splitRemoteClient(value: string): { name?: string; url: string } {
    if (typeof value !== "string") {
        return { url: "" };
    }
    const at = value.indexOf("@");
    if (at > 0 && !value.slice(0, at).includes("/")) {
        return { name: value.slice(0, at), url: value.slice(at + 1) };
    }
    return { url: value };
}

/**
 * Node's fetch may resolve "localhost" to ::1 first. Remote server entries are
 * fetched by Node, so only the NODE view uses the IPv4 loopback.
 *
 * Browser-facing URLs (entry/CSS injected into HTML) must keep the configured
 * host: rewriting localhost -> 127.0.0.1 there would make every remote asset
 * cross-origin relative to a page served from localhost.
 */
function toNodeHost(hostname: string): string {
    return hostname === "localhost" ? "127.0.0.1" : hostname;
}

function withNodeHost(url: URL): URL {
    const copy = new URL(url.href);
    copy.hostname = toNodeHost(copy.hostname);
    return copy;
}

function getManifestUrl(browserEntry: URL, entry: IRemoteFederationEntry): URL {
    if (entry.manifestUrl) {
        return new URL(entry.manifestUrl);
    }
    return new URL(browserEntry.href.replace(/\.js($|\?)/, ".manifest.json$1"));
}

async function fetchManifest(url: URL, timeout: number): Promise<IRemoteManifest | undefined> {
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeout);
        timer.unref?.();
        const response = await fetch(url, { signal: controller.signal });
        clearTimeout(timer);
        if (!response.ok) {
            logger.debug("remote manifest unavailable", url.href, response.status);
            return undefined;
        }
        return (await response.json()) as IRemoteManifest;
    } catch (e) {
        logger.debug("remote manifest fetch failed", url.href, e.message);
        return undefined;
    }
}

/**
 * Legacy convention, kept as a fallback when a remote does not publish a
 * manifest:
 *   client: <base>/static/client/federate/<name>_remote.js
 *   server: <base>/static/client/server/<name>-ssr_server.js
 */
function deriveServerUrl(remoteName: string, nodeEntry: URL): string | undefined {
    const serverPath = nodeEntry.pathname.replace(/\/federate\/[^/]+$/, `/server/${remoteName}-ssr_server.js`);
    if (serverPath === nodeEntry.pathname) {
        return undefined;
    }
    return `${nodeEntry.origin}${serverPath}`;
}

function resolveExposeCss(
    manifest: IRemoteManifest | undefined,
    browserEntry: URL,
): Record<string, IPublicRemoteExpose> {
    const exposes: Record<string, IPublicRemoteExpose> = {};
    if (!manifest || !manifest.client || !manifest.client.exposes) {
        return exposes;
    }
    const clientRoot = new URL(manifest.publicPath || "./", browserEntry);
    for (const [exposeName, assets] of Object.entries(manifest.client.exposes)) {
        const css = (assets.css || [])
            .filter(Boolean)
            .map(rel => new URL(rel, clientRoot).href);
        exposes[exposeName] = { css };
    }
    return exposes;
}

/**
 * Resolve federation.remotes into runtime configs.
 *
 * Only `client` (the browser entry URL) is required. The manifest next to it is
 * the remote's self-description: server entry, exposes, per-expose CSS,
 * publicPath. Explicit serverUrl/manifestUrl/cssUrl still win.
 */
export async function resolveRemoteConfigs(federation: any): Promise<IRemoteServerConfig[]> {
    const remotes = federation && federation.remotes;
    if (!remotes || typeof remotes !== "object") {
        return [];
    }
    const configs: IRemoteServerConfig[] = [];
    for (const [name, raw] of Object.entries(remotes) as [string, IRemoteFederationEntry | string][]) {
        let entry: IRemoteFederationEntry;
        if (typeof raw === "string") {
            entry = { client: splitRemoteClient(raw).url };
        } else if (raw && typeof raw === "object") {
            entry = raw;
        } else {
            continue;
        }
        const clientUrl = entry.client ? splitRemoteClient(entry.client).url : "";
        if (!clientUrl) {
            logger.warn("remote has no client entry; skipped", name);
            continue;
        }
        let browserEntry: URL;
        try {
            browserEntry = new URL(clientUrl);
        } catch (e) {
            logger.warn("remote client entry is not an absolute URL; skipped", name, clientUrl);
            continue;
        }
        const nodeEntry = withNodeHost(browserEntry);
        const timeout = entry.timeout ?? 3000;
        const manifestUrl = getManifestUrl(browserEntry, entry);
        const nodeManifestUrl = withNodeHost(manifestUrl);
        const manifest = entry.manifest === false
            ? undefined
            : await fetchManifest(nodeManifestUrl, timeout);

        let server: string | undefined = entry.serverUrl;
        if (!server && manifest?.server?.entry) {
            server = new URL(manifest.server.entry, nodeManifestUrl).href;
        }
        if (!server) {
            server = deriveServerUrl(name, nodeEntry);
        }
        if (!server) {
            logger.warn("remote has no server entry (serverUrl/manifest) and none derivable; client-only", name);
            continue;
        }
        const allowedHosts = entry.allowedHosts
            ?? Array.from(new Set([
                browserEntry.hostname,
                nodeEntry.hostname,
                (() => {
                    try {
                        return new URL(server).hostname;
                    } catch {
                        return "";
                    }
                })(),
            ].filter(Boolean)));
        configs.push({
            name,
            server,
            serverExplicit: !!entry.serverUrl,
            browserEntry: browserEntry.href,
            browserBase: browserEntry.origin,
            nodeBase: nodeEntry.origin,
            manifestUrl: nodeManifestUrl.href,
            manifest,
            manifestEnabled: entry.manifest !== false,
            timeout,
            contractVersion: entry.contractVersion,
            allowedHosts,
            revalidate: entry.revalidate,
            // Remote data is fetched by the host process, so default to the
            // Node-reachable origin.
            apiBase: entry.apiBase || nodeEntry.origin,
            cssUrl: entry.cssUrl,
            checksum: entry.checksum,
            dataTimeout: entry.dataTimeout,
            maxDataSize: entry.maxDataSize,
        });
    }
    return configs;
}

/** Public remote table injected as window.__REMOTES__ (browser URLs only). */
let publicRemotes: Record<string, IPublicRemote> = {};
let publicRemotesJSON = "{}";
let cspSources: ICspSources = { script: [], style: [], connect: [], font: [] };
let publicCacheSignature = "";

function getPublicCacheSignature(configs: IRemoteServerConfig[]): string {
    return configs
        .map(config => [
            config.name,
            config.browserEntry || "",
            config.manifest?.builtAt || "",
            config.manifest?.server?.checksum || "",
            config.cssUrl || "",
        ].join(":"))
        .join("|");
}

/**
 * A manifest may arrive after startup (host boots before its remotes), so the
 * public table is rebuilt whenever a resolved config changed. This is cheap:
 * only the few remote configs are compared, not the whole route table.
 */
function ensurePublicCache(): void {
    const configs = getRemoteConfigs();
    const signature = getPublicCacheSignature(configs);
    if (signature === publicCacheSignature) {
        return;
    }
    rebuildPublicCache(configs);
    publicCacheSignature = signature;
}

function rebuildPublicCache(configs: IRemoteServerConfig[]): void {
    const remotes: Record<string, IPublicRemote> = {};
    const script = new Set<string>();
    const style = new Set<string>();
    const connect = new Set<string>();
    const font = new Set<string>();
    for (const config of configs) {
        if (!config.browserEntry) {
            continue;
        }
        const exposes = resolveExposeCss(config.manifest, new URL(config.browserEntry));
        // Legacy single css override: attach it to every expose.
        if (config.cssUrl) {
            for (const expose of Object.keys(exposes)) {
                if (!exposes[expose].css.includes(config.cssUrl)) {
                    exposes[expose].css.push(config.cssUrl);
                }
            }
        }
        remotes[config.name] = {
            name: config.manifest?.name || config.name,
            // Browser component code may call its own API: give it the
            // browser-visible origin, never the Node-only 127 host.
            apiBase: config.browserBase,
            format: config.manifest?.format === "esm" ? "esm" : "classic",
            entry: config.browserEntry,
            exposes,
        };
        try {
            const origin = new URL(config.browserEntry).origin;
            script.add(origin);
            connect.add(origin);
            for (const expose of Object.values(exposes)) {
                for (const href of expose.css) {
                    style.add(new URL(href).origin);
                }
            }
        } catch {
            // malformed config already warned elsewhere
        }
    }
    publicRemotes = remotes;
    publicRemotesJSON = JSON.stringify(remotes);
    cspSources = {
        script: Array.from(script),
        style: Array.from(new Set([...style, ...script])),
        connect: Array.from(connect),
        font: Array.from(style),
    };
}

export function getPublicRemotes(): Record<string, IPublicRemote> {
    ensurePublicCache();
    return publicRemotes;
}

/** Endpoint the browser calls to fetch asset info for a remote it has not used yet. */
export const REMOTE_ASSETS_ENDPOINT = "/api/_mizar/remote-assets";

export function getPublicRemote(name: string): IPublicRemote | undefined {
    ensurePublicCache();
    return publicRemotes[name];
}

/** Cached JSON string, so per-request rendering does not re-serialize it. */
export function getPublicRemotesJSON(): string {
    ensurePublicCache();
    return publicRemotesJSON;
}

export function getRemoteCspSources(): ICspSources {
    ensurePublicCache();
    return cspSources;
}

export interface IRemoteAssetRewriteRule {
    token: string;
    origin: string;
}

function sanitizeTokenName(name: string): string {
    return String(name || "").replace(/[^A-Za-z0-9_]/g, "_");
}

/**
 * Remote server bundles emit JS-imported asset URLs with a placeholder origin
 * (`__MIZAR_ASSET_BASE_<name>__`) when their cdn is relative. The host replaces
 * it with the remote's browser origin at render time, so an image imported by
 * micro_1 always resolves to micro_1, never to the host origin.
 */
export function getRemoteAssetRewriteRules(): IRemoteAssetRewriteRule[] {
    ensurePublicCache();
    return getRemoteConfigs()
        .filter(config => !!config.browserBase)
        .map(config => ({
            token: `__MIZAR_ASSET_BASE_${sanitizeTokenName(config.name)}__`,
            origin: config.browserBase as string,
        }));
}

export function rewriteRemoteAssetUrls(text: string): string {
    if (!text || text.indexOf("__MIZAR_ASSET_BASE_") === -1) {
        return text;
    }
    let result = text;
    for (const rule of getRemoteAssetRewriteRules()) {
        result = result.split(rule.token).join(rule.origin);
    }
    return result;
}

/** CSS links for the remote exposes actually rendered by this page. */
export function getRemoteCssLinks(moduleIds: string[]): string[] {
    ensurePublicCache();
    const links: string[] = [];
    for (const moduleId of moduleIds || []) {
        const slash = moduleId.indexOf("/");
        if (slash < 1) {
            continue;
        }
        const remoteName = moduleId.slice(0, slash);
        const exposeName = moduleId.slice(slash + 1);
        const remote = publicRemotes[remoteName];
        const css = remote && remote.exposes[exposeName] && remote.exposes[exposeName].css;
        for (const href of css || []) {
            if (!links.includes(href)) {
                links.push(href);
            }
        }
    }
    return links;
}

/** Every configured CSS, used for the streaming shell (head is written first). */
export function getAllRemoteCssLinks(): string[] {
    ensurePublicCache();
    const links: string[] = [];
    for (const remote of Object.values(publicRemotes)) {
        for (const expose of Object.values(remote.exposes)) {
            for (const href of expose.css) {
                if (!links.includes(href)) {
                    links.push(href);
                }
            }
        }
    }
    return links;
}

export function readFederationConfig(configPath = "./config/configure.json"): any {
    try {
        const resolved = path.resolve(configPath);
        if (!fs.existsSync(resolved)) {
            return {};
        }
        return fs.readJSONSync(resolved) || {};
    } catch (e) {
        logger.warn("read configure.json failed", e);
        return {};
    }
}

/**
 * Startup bootstrap for M1: read federation.remotes from config/configure.json,
 * resolve each remote's manifest, load every server entry, and build the public
 * remote table injected into pages.
 */
export async function loadRemotesFromConfig(configPath?: string): Promise<IRemoteModule[]> {
    const configure = readFederationConfig(configPath);
    const federation = configure.federation;
    if (federation && federation.autoLoadRemotes === false) {
        logger.info("federation.autoLoadRemotes=false; skipping automatic remote load");
        return [];
    }
    const configs = await resolveRemoteConfigs(federation);
    rebuildPublicCache(configs);
    publicCacheSignature = getPublicCacheSignature(configs);
    if (configs.length === 0) {
        return [];
    }
    const loaded = await loadRemotes(configs, {
        // Manifests may become reachable after startup (host boots first). The
        // retry rounds update config.manifest, so rebuild the public table the
        // browser receives and the CSS link table with it.
        onRetry: () => {
            rebuildPublicCache(configs);
            publicCacheSignature = getPublicCacheSignature(configs);
        },
    });
    rebuildPublicCache(configs);
    publicCacheSignature = getPublicCacheSignature(configs);
    logger.info("remote registry", loaded.map(item => ({
        name: item.name,
        status: item.status,
        error: item.error,
    })));
    return loaded;
}
