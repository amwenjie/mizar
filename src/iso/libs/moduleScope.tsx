import React, { useContext, useMemo, useSyncExternalStore } from "react";
import { globalSliceKey } from "./globalState.js";
import { tagAction, type IMizarStoreController } from "./storeController.js";

/**
 * One module scope for every local/remote module (docs/框架设计宪法.md §7).
 *
 * `defineStateful()` establishes the scope; the framework hooks read it. The context
 * object itself is shared through a `Symbol.for` registry so the host bundle and
 * a remote mizar copy use the same React context instead of each creating a
 * private one. The value is per render tree, so concurrent SSR requests stay
 * isolated.
 */
export type ModuleDispatchMode = "page" | "scoped";

export interface IModuleScope {
    store: any;
    controller: IMizarStoreController | null;
    pageKey: string;
    moduleId: string;
    scopeKey: string;
    owner?: string;
    global: boolean;
    page: boolean;
    dispatchMode: ModuleDispatchMode;
}

const CONTEXT_KEY = Symbol.for("@mizar/module-scope-context");
const STORE_CONTEXT_KEY = Symbol.for("@mizar/store-context");

function getScopeContext(): React.Context<IModuleScope | null> {
    const globalStore = globalThis as any;
    if (!globalStore[CONTEXT_KEY]) {
        globalStore[CONTEXT_KEY] = React.createContext<IModuleScope | null>(null);
    }
    return globalStore[CONTEXT_KEY];
}

function getStoreContext(): React.Context<any> {
    const globalStore = globalThis as any;
    if (!globalStore[STORE_CONTEXT_KEY]) {
        globalStore[STORE_CONTEXT_KEY] = React.createContext<any>(null);
    }
    return globalStore[STORE_CONTEXT_KEY];
}

/**
 * Framework-owned store context. bootstrap/pageRender provide the store here,
 * and defineStateful/hooks read it; the framework has no react-redux dependency.
 */
export function MizarStoreProvider(props: {
    store: any;
    children?: React.ReactNode;
}): React.ReactElement {
    const Context = getStoreContext();
    return React.createElement(Context.Provider, { value: props.store }, props.children);
}

export function useMizarStore(): any {
    const store = useContext(getStoreContext());
    if (!store) {
        throw new Error(
            "[mizar] MizarStoreProvider is missing; wrap the app root with "
            + "<MizarStoreProvider store={store}>.",
        );
    }
    return store;
}

/** Optional scope lookup: defineStateful can be top-level or nested. */
export function useOptionalModuleScope(): IModuleScope | null {
    return useContext(getScopeContext());
}

/**
 * The shared React contexts, exposed for the server remote sandbox. A remote
 * bundle runs in its own VM global; the host copies these two context objects
 * into that sandbox so host providers are visible to the remote mizar copy.
 */
export function getModuleScopeContext(): React.Context<IModuleScope | null> {
    return getScopeContext();
}

export function getMizarStoreContext(): React.Context<any> {
    return getStoreContext();
}

export function ModuleScopeProvider(props: {
    value: IModuleScope;
    children?: React.ReactNode;
}): React.ReactElement {
    const Context = getScopeContext();
    return React.createElement(Context.Provider, { value: props.value }, props.children);
}

/** Internal: read the nearest module scope. Throws outside a defineStateful boundary. */
export function useModuleScope(): IModuleScope {
    const scope = useContext(getScopeContext());
    if (!scope) {
        throw new Error(
            "[mizar] useModuleState/useModuleDispatch must be used inside a "
            + "defineStateful() module boundary (or a child of one).",
        );
    }
    return scope;
}

function useScopeSlice(scope: IModuleScope, key: string): any {
    const getSnapshot = () => scope.store.getState()[key];
    return useSyncExternalStore(
        scope.store.subscribe,
        getSnapshot,
        getSnapshot,
    );
}

/**
 * Read the current module's state slice.
 *
 * A stateless child inherits the nearest defineStateful() scope; a child that
 * needs its own independent slice must be a defineStateful() module itself.
 */
export function useModuleState<T = any>(selector?: (state: any) => T): T {
    const scope = useModuleScope();
    const slice = useScopeSlice(scope, scope.scopeKey);
    return selector ? selector(slice) : slice as T;
}

function createScopedDispatch(scope: IModuleScope): (action: any) => any {
    const dispatch = scope.store.dispatch;
    if (scope.dispatchMode === "page") {
        return dispatch;
    }
    const scoped = (action: any) => {
        if (typeof action === "function") {
            return dispatch((innerDispatch: any, getState: any, extra: any) => (
                action(scoped, getState, extra)
            ));
        }
        return dispatch(tagAction(action, scope.scopeKey, true));
    };
    return scoped;
}

/**
 * Dispatch for the current module. Page modules keep normal page-level Redux
 * semantics; component/global modules get an action tag for their own slice.
 */
export function useModuleDispatch(): (action: any) => any {
    const scope = useModuleScope();
    return useMemo(
        () => createScopedDispatch(scope),
        [scope.store, scope.scopeKey, scope.dispatchMode],
    );
}

/** Identity/context of the current module; no state subscription. */
export function useModuleContext(): Omit<IModuleScope, "store" | "controller"> {
    const scope = useModuleScope();
    return useMemo(() => ({
        pageKey: scope.pageKey,
        moduleId: scope.moduleId,
        scopeKey: scope.scopeKey,
        owner: scope.owner,
        global: scope.global,
        page: scope.page,
        dispatchMode: scope.dispatchMode,
    }), [
        scope.pageKey,
        scope.moduleId,
        scope.scopeKey,
        scope.owner,
        scope.global,
        scope.page,
        scope.dispatchMode,
    ]);
}

/** Read the current page's base reducer state from inside any module scope. */
export function usePageState<T = any>(selector?: (state: any) => T): T {
    const scope = useModuleScope();
    const key = scope.controller ? scope.controller.pageReducer : "";
    const slice = useScopeSlice(scope, key);
    return selector ? selector(slice) : slice as T;
}

/**
 * Dispatch at page level from any nested module scope. This is the explicit
 * replacement for "child notifies parent page" without threading callbacks.
 * Component-owned state should use useModuleDispatch() instead.
 */
export function usePageDispatch(): (action: any) => any {
    const scope = useModuleScope();
    const pageKey = scope.pageKey;
    return useMemo(() => {
        const dispatch = scope.store.dispatch;
        const pageDispatch = (action: any) => {
            if (typeof action === "function") {
                return dispatch((innerDispatch: any, getState: any, extra: any) => (
                    action(pageDispatch, getState, extra)
                ));
            }
            return dispatch(tagAction(action, pageKey, true));
        };
        return pageDispatch;
    }, [scope.store, pageKey]);
}

/**
 * Explicit cross-module global state. The module must have been declared with
 * defineGlobalStateful(); this hook does not create a scope.
 */
export function useGlobalState<T = any>(moduleId: string, selector?: (state: any) => T): T {
    const scope = useModuleScope();
    const key = globalSliceKey(moduleId);
    const slice = useScopeSlice(scope, key);
    return selector ? selector(slice) : slice as T;
}

export function useGlobalDispatch(moduleId: string): (action: any) => any {
    const scope = useModuleScope();
    return useMemo(
        () => createScopedDispatch({ ...scope, scopeKey: globalSliceKey(moduleId), dispatchMode: "scoped" }),
        [scope.store, scope.scopeKey, moduleId],
    );
}
