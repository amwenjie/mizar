import { getBootRemoteAssets, getBootRemotesEndpoint } from "./boot.js";
import { registerRemoteComponent, getRemoteComponent } from "./remoteLoaders.js";
import { registerRemoteOrigin } from "./remoteRequest.js";

/**
 * Browser-side remote component loader.
 *
 * The page only inlines asset info for the remotes that SSR actually rendered
 * (window.__MIZAR__.remotes.assets). A remote first used by client-side
 * navigation is resolved through the framework endpoint
 * GET /api/_mizar/remote-assets/:name and then cached.
 *
 * Loading:
 *   classic: <script src=entry> -> window[name] -> container.init/get
 *   esm:     import(entry)      -> container.init/get
 */
export interface IRemoteExposeAssets {
    js?: string[];
    css?: string[];
}

export interface IPublicRemote {
    /** Module Federation global name (classic container) */
    name?: string;
    /** Browser-reachable origin of the remote, for remote-owned data calls. */
    apiBase?: string;
    /** "classic" (default) or "esm". */
    format?: "classic" | "esm";
    entry: string;
    exposes: Record<string, IRemoteExposeAssets>;
}

type ContainerLike = {
    init: (shareScope: any) => Promise<void> | void;
    get: (module: string) => Promise<() => any>;
};

declare const __webpack_init_sharing__: ((scope?: string) => Promise<void>) | undefined;
declare const __webpack_share_scopes__: { default?: any } | undefined;

const containerCache = new Map<string, Promise<ContainerLike>>();
const exposeCache = new Map<string, Promise<any>>();
const infoPromiseCache = new Map<string, Promise<IPublicRemote>>();
const styleCache = new Map<string, Promise<void>>();
const remoteInfoCache = new Map<string, IPublicRemote>();
const failures = new Map<string, { error: any; at: number; retryAt: number }>();
const FAILURE_TTL = 5000;

export function getRemoteFailure(name: string): { error: any; at: number; retryAt: number } | undefined {
    const failure = failures.get(name);
    if (!failure) {
        return undefined;
    }
    if (failure.retryAt <= Date.now()) {
        failures.delete(name);
        return undefined;
    }
    return failure;
}

/**
 * Remember a failed remote so other RemoteBoundary instances on the same page
 * do not hammer the entry/data endpoints. One console line per failure window.
 */
export function markRemoteFailure(name: string, error: any): void {
    const now = Date.now();
    const existing = failures.get(name);
    if (existing && existing.retryAt > now) {
        return;
    }
    failures.set(name, { error, at: now, retryAt: now + FAILURE_TTL });
    console.error("[mizar] remote unavailable", name, error);
}

export function getRemoteInfo(name: string): IPublicRemote | undefined {
    return remoteInfoCache.get(name) || getBootRemoteAssets()[name];
}

function splitModuleId(moduleId: string): { remoteName: string; exposeName: string } {
    const slash = moduleId.indexOf("/");
    if (slash < 1) {
        throw new Error(`[mizar] invalid remote module id "${moduleId}", expected "remote/expose"`);
    }
    return {
        remoteName: moduleId.slice(0, slash),
        exposeName: moduleId.slice(slash + 1),
    };
}

async function fetchRemoteInfo(remoteName: string): Promise<IPublicRemote> {
    const cached = getRemoteInfo(remoteName);
    if (cached) {
        return cached;
    }
    const pending = infoPromiseCache.get(remoteName);
    if (pending) {
        return pending;
    }
    const endpoint = getBootRemotesEndpoint();
    if (!endpoint) {
        throw new Error(`[mizar] remote "${remoteName}" is not known and no remote-assets endpoint is available`);
    }
    const promise = (async () => {
        const response = await fetch(`${endpoint}/${encodeURIComponent(remoteName)}`, {
            headers: { accept: "application/json" },
        });
        if (!response.ok) {
            throw new Error(`[mizar] cannot resolve remote "${remoteName}" (HTTP ${response.status})`);
        }
        const info = await response.json() as IPublicRemote;
        remoteInfoCache.set(remoteName, info);
        return info;
    })();
    infoPromiseCache.set(remoteName, promise);
    promise.catch(() => undefined).finally(() => {
        if (infoPromiseCache.get(remoteName) === promise) {
            infoPromiseCache.delete(remoteName);
        }
    });
    return promise;
}

function injectScript(src: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const existing = Array.from(document.getElementsByTagName("script"))
            .find(script => script.src === src || script.getAttribute("data-mizar-remote") === src);
        if (existing) {
            resolve();
            return;
        }
        const script = document.createElement("script");
        script.src = src;
        script.async = true;
        script.setAttribute("data-mizar-remote", src);
        script.onload = () => resolve();
        script.onerror = () => reject(new Error(`[mizar] failed to load remote entry: ${src}`));
        document.head.appendChild(script);
    });
}

function loadStyle(href: string): Promise<void> {
    if (!href) {
        return Promise.resolve();
    }
    if (styleCache.has(href)) {
        return styleCache.get(href)!;
    }
    const promise = new Promise<void>((resolve) => {
        // A streaming SSR page may already have emitted this stylesheet next to
        // the component; do not request it twice.
        const existing = document.querySelector(`link[data-mizar-remote-css="${href}"]`);
        if (existing) {
            resolve();
            return;
        }
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = href;
        link.setAttribute("data-mizar-remote-css", href);
        // A CSS failure must not block the component.
        link.onload = () => resolve();
        link.onerror = () => resolve();
        document.head.appendChild(link);
    });
    styleCache.set(href, promise);
    return promise;
}

async function getClassicContainer(remoteName: string, info: IPublicRemote): Promise<ContainerLike> {
    await injectScript(info.entry);
    const mfName = info.name || remoteName;
    const container = (window as any)[mfName] as ContainerLike | undefined;
    if (!container || typeof container.get !== "function") {
        throw new Error(
            `[mizar] remote "${remoteName}" did not register a Module Federation container "${mfName}" at ${info.entry}`,
        );
    }
    return container;
}

async function getEsmContainer(info: IPublicRemote): Promise<ContainerLike> {
    // webpackIgnore keeps this as a real native dynamic import at runtime.
    const container = await import(/* webpackIgnore: true */ info.entry) as any;
    if (!container || typeof container.get !== "function") {
        throw new Error(`[mizar] remote ESM entry has no container exports: ${info.entry}`);
    }
    return container;
}

async function getContainer(remoteName: string, info: IPublicRemote): Promise<ContainerLike> {
    const key = `${remoteName}@${info.entry}`;
    if (!containerCache.has(key)) {
        const promise = (async () => {
            // Remote code calls relative URLs as if it were in its own app;
            // register the browser origin before evaluating its container.
            try {
                const origin = info.apiBase || new URL(info.entry).origin;
                registerRemoteOrigin(remoteName, origin);
            } catch {
                // malformed entry surfaces when the script/import runs
            }
            const container = info.format === "esm"
                ? await getEsmContainer(info)
                : await getClassicContainer(remoteName, info);
            // These are webpack's share-runtime globals, not window properties.
            // Referencing them as free variables also makes webpack emit the
            // share runtime even when the host build has no static `remotes`.
            const initSharing = typeof __webpack_init_sharing__ === "function"
                ? __webpack_init_sharing__
                : undefined;
            if (initSharing) {
                await initSharing("default");
            }
            const shareScopes = typeof __webpack_share_scopes__ === "object"
                ? __webpack_share_scopes__
                : undefined;
            const shareScope = shareScopes && shareScopes.default;
            try {
                await container.init(shareScope || {});
            } catch (e) {
                // "already initialized" is fine; anything else surfaces below.
                const message = e instanceof Error ? e.message : String(e);
                if (!/already initialized/i.test(message)) {
                    throw e;
                }
            }
            return container;
        })();
        containerCache.set(key, promise);
        promise.catch(() => {
            if (containerCache.get(key) === promise) {
                containerCache.delete(key);
            }
        });
    }
    return containerCache.get(key)!;
}

/**
 * Load one remote expose and register the resulting component.
 * CSS declared by the remote manifest is injected before the component mounts.
 */
export async function loadRemoteExpose(moduleId: string): Promise<any> {
    const cached = getRemoteComponent(moduleId);
    if (cached) {
        return cached;
    }
    const { remoteName, exposeName } = splitModuleId(moduleId);
    const failure = getRemoteFailure(remoteName);
    if (failure) {
        throw failure.error;
    }
    const pending = exposeCache.get(moduleId);
    if (pending) {
        return pending;
    }
    const promise = (async () => {
        const info = await fetchRemoteInfo(remoteName);
        const assets = info.exposes?.[exposeName];
        if (assets && Array.isArray(assets.css) && assets.css.length > 0) {
            await Promise.all(assets.css.map(loadStyle));
        }
        const container = await getContainer(remoteName, info);
        const factory = await container.get(`./${exposeName}`);
        const module = factory();
        const component = module && module.default !== undefined ? module.default : module;
        registerRemoteComponent(moduleId, component);
        failures.delete(remoteName);
        return component;
    })();
    exposeCache.set(moduleId, promise);
    promise.catch((error) => {
        if (exposeCache.get(moduleId) === promise) {
            exposeCache.delete(moduleId);
        }
        markRemoteFailure(remoteName, error);
    });
    return promise;
}

/**
 * Called by bootstrap before hydration: only the remotes that SSR actually
 * rendered are awaited. A failure never blocks hydration; RemoteBoundary falls
 * back to its own fallback in that case.
 */
export async function preloadRemoteComponents(moduleIds?: string[]): Promise<void> {
    if (!Array.isArray(moduleIds) || moduleIds.length === 0) {
        return;
    }
    await Promise.all(moduleIds.map(async (moduleId) => {
        try {
            await loadRemoteExpose(moduleId);
        } catch (e) {
            const name = moduleId.split("/")[0];
            markRemoteFailure(name, e);
        }
    }));
}
