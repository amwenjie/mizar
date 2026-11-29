import type { IPublicRemote } from "./remoteRuntime.js";

/**
 * The single bootstrap object injected into the page.
 *
 * Everything the browser needs for hydration lives here instead of a pile of
 * unrelated window globals:
 *
 *   window.__MIZAR__ = {
 *     app:    { name, base },
 *     render: { mode: "hydrate" | "csr" | "no-hydrate", remoteCss: "head" | "inline" | "none" },
 *     state:  <page redux state>,
 *     remotes: { endpoint, used: string[], assets: { [name]: IPublicRemote } },
 *     internal?: { droppedPreload?: Record<string, any> }
 *   }
 */
export interface IMizarBoot {
    version?: number;
    /**
     * Only present when runtime context is needed (e.g. a non-root basePath).
     * A single/root SPA no longer receives an internal app name or "/" base.
     */
    app?: { name?: string; base?: string };
    /** Full URL this document was rendered for (diagnostics). */
    route?: string;
    /**
     * Page scope of this document. `key` is route-derived (never an SPA name);
     * `reducer` is the page's own base reducer name (may be empty).
     */
    page?: { key: string; reducer: string };
    render: {
        mode: "hydrate" | "csr" | "no-hydrate";
        /** "head": CSS lives in SSR <head>; "inline": emitted next to the component; "none": client injects. */
        remoteCss: "head" | "inline" | "none";
        /** Slice key -> params/query signature already fetched during SSR. */
        loadedData?: Record<string, string>;
    };
    state: any;
    remotes: {
        endpoint: string;
        used: string[];
        assets: Record<string, IPublicRemote>;
        /**
         * Remotes known unavailable on the server. The browser skips their
         * entry/data requests until retryAfterMs has elapsed.
         */
        unavailable?: Record<string, { reason?: string; retryAfterMs?: number }>;
    };
    internal?: {
        droppedPreload?: Record<string, any>;
    };
}

export function getBoot(): IMizarBoot | null {
    if (typeof window === "undefined") {
        return null;
    }
    return (window as any).__MIZAR__ || null;
}

export function getBootApp(): { name: string; base: string } {
    const boot = getBoot();
    return {
        name: boot && boot.app && boot.app.name ? boot.app.name : "",
        base: boot && boot.app && boot.app.base ? boot.app.base : "/",
    };
}

export function getBootPage(): { key: string; reducer: string } {
    const boot = getBoot();
    const page = boot && boot.page;
    return {
        key: page && typeof page.key === "string" ? page.key : "",
        reducer: page && typeof page.reducer === "string" ? page.reducer : "",
    };
}

export function getBootLoadedData(): Record<string, string> {
    const boot = getBoot();
    const loaded = boot && boot.render && boot.render.loadedData;
    return loaded && typeof loaded === "object" ? { ...loaded } : {};
}

/** Take the page state out of the boot object (it is only needed once). */
export function takeBootState(): any {
    const boot = getBoot();
    if (!boot) {
        return {};
    }
    const state = boot.state || {};
    delete boot.state;
    return state;
}

export function getBootRemoteAssets(): Record<string, IPublicRemote> {
    const boot = getBoot();
    return boot && boot.remotes && boot.remotes.assets ? boot.remotes.assets : {};
}

export function getBootRemotesEndpoint(): string {
    const boot = getBoot();
    return boot && boot.remotes && boot.remotes.endpoint ? boot.remotes.endpoint : "";
}

export function getBootUsedRemotes(): string[] {
    const boot = getBoot();
    return boot && boot.remotes && Array.isArray(boot.remotes.used) ? boot.remotes.used : [];
}
