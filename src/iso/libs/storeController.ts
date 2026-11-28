import type { Reducer } from "redux";

/**
 * The controller is attached to the Redux store itself:
 *
 *   store.__mizar = { version, pageKey, pageReducer, ensureSlice, applyData, ... }
 *
 * The store is the one object that is already shared across bundle boundaries:
 * every mizar copy (host, remote container, nested remote) reaches it through
 * the SHARED react-redux Provider via useStore(). No module singleton, no
 * window global and no new intermediate file are required.
 *
 * A remote copy only calls the methods below; the implementation always lives
 * in the host store, so reducer composition / request-scoped SSR readers are
 * never duplicated in a remote bundle.
 */
export const STORE_CONTROLLER_KEY = "__mizar";
export const STORE_CONTROLLER_VERSION = 1;

/**
 * Page-scope marker on actions. Symbol.for is shared by all bundles and vm
 * contexts of the same realm, is invisible to JSON/Redux DevTools and does not
 * require a global registry.
 */
export const PAGE_SCOPE_TAG: symbol = typeof Symbol === "function"
    ? Symbol.for("@mizar/page-scope")
    : ("@mizar/page-scope" as any);

export interface IPageContext {
    key: string;
    reducer: string;
    params: Record<string, any>;
    query: Record<string, any>;
}

export interface ISliceEntry {
    reducer: Reducer;
    /** Local reducer id (for diagnostics and late replay). */
    id?: string;
    /** The page key the slice was mounted under (empty for global slices). */
    pageKey?: string;
    /** One slice per app; never page-scoped, retained across navigation. */
    global?: boolean;
}

export interface IComponentDataReadOptions {
    component: any;
    sliceKey: string;
    reducer?: Reducer;
    owner?: string;
    global?: boolean;
    params?: Record<string, any>;
    query?: Record<string, any>;
    body?: Record<string, any>;
}

export interface IComponentDataFetchOptions extends IComponentDataReadOptions {
    timeout?: number;
}

export interface IMizarStoreController {
    version: number;
    appId: string;
    pageKey: string;
    pageReducer: string;
    params: Record<string, any>;
    query: Record<string, any>;
    baseReducers: Set<string>;
    slices: Map<string, ISliceEntry>;
    loadedData: Record<string, string>;
    /** pageKey -> params/query signature of the page's own getInitialData. */
    pageLoaded: Record<string, string>;
    dropped: Record<string, any>;
    unavailable: Record<string, { reason?: string; retryAfterMs?: number }>;
    /** Join a page-scoped slice to the store and recompose. */
    ensureSlice(key: string, reducer: Reducer, entry?: { id?: string; pageKey?: string; global?: boolean }): void;
    hasSlice(key: string): boolean;
    /** Promote a reducer to a page's own base slice. */
    markPage(reducerName: string): void;
    /** Late local registration (loadable page/component/global). */
    registerLocalReducer(id: string, reducer: Reducer, global?: boolean): void;
    /** Dispatch pageInit<key> with data. */
    applyData(key: string, data: any): void;
    getLoaded(key: string): string | undefined;
    setLoaded(key: string, signature: string): void;
    /** Page-level getInitialData cache marker (not a component slice signature). */
    getPageLoaded(pageKey: string): string | undefined;
    setPageLoaded(pageKey: string, signature: string): void;
    /** Current store state (host store; available to every mizar copy). */
    getState(): any;
    setPageContext(context: Partial<IPageContext>): void;
    getPageContext(): IPageContext;
    setRemoteRuntime(runtime: Partial<IRemoteRuntime>): void;
    getUnavailable(): Record<string, { reason?: string; retryAfterMs?: number }>;
    getReducerMap(): Record<string, Reducer>;

    /** Server-only: may throw a promise to suspend (SSR). */
    readData?: (options: IComponentDataReadOptions) => any;
    /** Server streaming: at least one component-data boundary suspended. */
    streamSuspended?: boolean;
    /** Browser-only: hosted by the HOST mizar; remote copies only call it. */
    fetchData?: (options: IComponentDataFetchOptions) => Promise<any>;

    /** Server-only remote render helpers (request scoped). */
    remoteCollector?: { add(moduleId: string): void; list(): string[] };
    inlineCss?: boolean;
    getRemoteCss?: (moduleId: string) => string[];
    markRemoteUnavailable?: (name: string, reason?: string) => void;
}

export interface IRemoteRuntime {
    readData: (options: IComponentDataReadOptions) => any;
    fetchData: (options: IComponentDataFetchOptions) => Promise<any>;
    remoteCollector: { add(moduleId: string): void; list(): string[] };
    inlineCss: boolean;
    getRemoteCss: (moduleId: string) => string[];
    markRemoteUnavailable: (name: string, reason?: string) => void;
}

let existingStore: any;

/** Client singleton store used by late loadable registration / fetch loading. */
export function getExistingStore(): any {
    return existingStore;
}

export function setExistingStore(store: any): void {
    existingStore = store;
}

export function attachStoreController(store: any, controller: IMizarStoreController): void {
    if (!store || !controller) {
        return;
    }
    try {
        Object.defineProperty(store, STORE_CONTROLLER_KEY, {
            value: controller,
            configurable: true,
            enumerable: false,
            writable: false,
        });
    } catch {
        store[STORE_CONTROLLER_KEY] = controller;
    }
}

export function getStoreController(store: any): IMizarStoreController | null {
    const controller = store && store[STORE_CONTROLLER_KEY];
    if (!controller) {
        return null;
    }
    if (controller.version !== STORE_CONTROLLER_VERSION) {
        if (typeof console !== "undefined") {
            console.error(
                "[mizar] incompatible store controller version:",
                controller.version,
                "expected",
                STORE_CONTROLLER_VERSION,
            );
        }
        return null;
    }
    return controller;
}

/**
 * Tag a plain action with the current page. This is what keeps retained
 * old-page slices from reacting to actions dispatched on a new page.
 */
export function tagAction(action: any, pageKey: string, force = false): any {
    if (!pageKey || !action || typeof action !== "object") {
        return action;
    }
    if (!force && typeof action[PAGE_SCOPE_TAG] === "string") {
        return action;
    }
    try {
        Object.defineProperty(action, PAGE_SCOPE_TAG, {
            value: pageKey,
            configurable: true,
            enumerable: false,
            writable: true,
        });
        return action;
    } catch {
        // Frozen/sealed actions: clone once; middleware and reducers only need
        // the marker, not object identity.
        try {
            return Object.assign({}, action, { [PAGE_SCOPE_TAG]: pageKey });
        } catch {
            return action;
        }
    }
}
