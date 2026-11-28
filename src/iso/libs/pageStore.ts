import { configureStore } from "@reduxjs/toolkit";
import type { Reducer } from "redux";
import { pageInit } from "../../config/index.js";
import { globalSliceKey } from "./globalState.js";
import {
    composeReducers,
    composeStore,
    listReducerEntries,
} from "./reducerRegistry.js";
import {
    attachStoreController,
    setExistingStore,
    tagAction,
    type IMizarStoreController,
    type IPageContext,
    type ISliceEntry,
} from "./storeController.js";

export interface ICreatePageStoreOptions {
    appId?: string;
    pageKey?: string;
    pageReducer?: string;
    params?: Record<string, any>;
    query?: Record<string, any>;
    preloadedState?: Record<string, any>;
    loadedData?: Record<string, string>;
    /** Install as the client singleton (late loadable registration). */
    singleton?: boolean;
    devTools?: boolean;
}

type SliceEntryInput = { id?: string; pageKey?: string; global?: boolean };

type IControllerInternals = IMizarStoreController & {
    bindStore(store: any): void;
    seedSlice(key: string, reducer: Reducer, entry?: SliceEntryInput): void;
    replayDropped(): void;
    recompose(): void;
    setCompose(compose: () => Record<string, Reducer>): void;
    setRecompose(fn: () => void): void;
    getReducerMap(): Record<string, Reducer>;
};

function createController(options: ICreatePageStoreOptions): IControllerInternals {
    let store: any;
    let recomposeImpl: (() => void) | null = null;
    let composeImpl: () => Record<string, Reducer> = () => ({});

    const controller: any = {
        version: 1,
        appId: options.appId || "",
        pageKey: options.pageKey || "",
        pageReducer: options.pageReducer || "",
        params: options.params || {},
        query: options.query || {},
        baseReducers: new Set<string>(),
        slices: new Map<string, ISliceEntry>(),
        loadedData: { ...(options.loadedData || {}) },
        pageLoaded: {},
        dropped: {},
        unavailable: {},
    };
    if (options.pageReducer) {
        controller.baseReducers.add(options.pageReducer);
    }

    controller.bindStore = (value: any) => {
        store = value;
    };
    controller.setCompose = (compose: () => Record<string, Reducer>) => {
        composeImpl = compose;
    };
    controller.setRecompose = (fn: () => void) => {
        recomposeImpl = fn;
    };
    controller.getReducerMap = () => composeImpl();
    controller.recompose = () => {
        if (recomposeImpl) {
            recomposeImpl();
        }
    };

    const toSliceEntry = (reducer: Reducer, entry?: SliceEntryInput): ISliceEntry => {
        const isGlobal = !!(entry && entry.global);
        return {
            reducer,
            id: entry && entry.id,
            global: isGlobal,
            pageKey: isGlobal ? "" : ((entry && entry.pageKey) || controller.pageKey),
        };
    };

    controller.seedSlice = (key: string, reducer: Reducer, entry?: SliceEntryInput) => {
        if (!key || !reducer) {
            return;
        }
        const existing = controller.slices.get(key);
        if (existing && existing.reducer === reducer) {
            return;
        }
        controller.slices.set(key, toSliceEntry(reducer, entry));
    };

    controller.ensureSlice = (key: string, reducer: Reducer, entry?: SliceEntryInput) => {
        if (!key || !reducer) {
            return;
        }
        const existing = controller.slices.get(key);
        if (existing && existing.reducer === reducer) {
            return;
        }
        controller.slices.set(key, toSliceEntry(reducer, entry));
        controller.recompose();
        controller.replayDropped();
    };

    controller.hasSlice = (key: string) => controller.slices.has(key);

    controller.markPage = (reducerName: string) => {
        if (!reducerName || controller.baseReducers.has(reducerName)) {
            return;
        }
        controller.baseReducers.add(reducerName);
        controller.recompose();
        controller.replayDropped();
    };

    controller.registerLocalReducer = (id: string, reducer: Reducer, global = false) => {
        if (!id || !reducer) {
            return;
        }
        if (global) {
            controller.ensureSlice(globalSliceKey(id), reducer, { id, global: true });
            return;
        }
        if (controller.pageReducer === id || controller.baseReducers.has(id)) {
            // The boot page reducer is known before its module is evaluated.
            // Recompute even when the name was already reserved, otherwise the
            // late registration would never enter the reducer map.
            controller.baseReducers.add(id);
            controller.recompose();
            controller.replayDropped();
            return;
        }
        const key = controller.pageKey ? `${controller.pageKey}.${id}` : id;
        controller.ensureSlice(key, reducer, { id, pageKey: controller.pageKey });
    };

    controller.applyData = (key: string, data: any) => {
        if (!store || !key) {
            return;
        }
        store.dispatch({ type: `${pageInit}${key}`, data });
    };

    controller.getLoaded = (key: string) => controller.loadedData[key];
    controller.setLoaded = (key: string, signature: string) => {
        if (key) {
            controller.loadedData[key] = signature;
        }
    };
    controller.getPageLoaded = (pageKey: string) => controller.pageLoaded[pageKey];
    controller.setPageLoaded = (pageKey: string, signature: string) => {
        if (pageKey) {
            controller.pageLoaded[pageKey] = signature;
        }
    };
    controller.getState = () => (store ? store.getState() : undefined);

    controller.setPageContext = (context: Partial<IPageContext>) => {
        if (!context) {
            return;
        }
        if (typeof context.key === "string") {
            controller.pageKey = context.key;
        }
        if (typeof context.reducer === "string") {
            controller.pageReducer = context.reducer;
        }
        if (context.params) {
            controller.params = context.params;
        }
        if (context.query) {
            controller.query = context.query;
        }
    };
    controller.getPageContext = () => ({
        key: controller.pageKey,
        reducer: controller.pageReducer,
        params: controller.params,
        query: controller.query,
    });

    controller.setRemoteRuntime = (runtime: any) => {
        if (!runtime) {
            return;
        }
        for (const key of [
            "readData",
            "fetchData",
            "remoteCollector",
            "inlineCss",
            "getRemoteCss",
            "markRemoteUnavailable",
        ]) {
            if (runtime[key] !== undefined) {
                controller[key] = runtime[key];
            }
        }
    };

    controller.getUnavailable = () => controller.unavailable;

    controller.replayDropped = () => {
        if (!store) {
            return;
        }
        const map = controller.getReducerMap();
        for (const key of Object.keys(controller.dropped)) {
            if (!map[key]) {
                continue;
            }
            const data = controller.dropped[key];
            delete controller.dropped[key];
            store.dispatch({ type: `${pageInit}${key}`, data });
        }
    };

    return controller as IControllerInternals;
}

/**
 * Create a page store plus its controller.
 *
 * Server: one store per request (singleton=false).
 * Client: one store per document (singleton=true).
 */
export function createPageStore(options: ICreatePageStoreOptions): {
    store: any;
    controller: IMizarStoreController;
} {
    const controller = createController(options);
    controller.setCompose(() => composeStore(controller));

    for (const entry of listReducerEntries(options.appId)) {
        if (entry.id.startsWith("__") || controller.baseReducers.has(entry.id)) {
            continue;
        }
        if (entry.global) {
            controller.seedSlice(globalSliceKey(entry.id), entry.reducer, {
                id: entry.id,
                global: true,
            });
            continue;
        }
        const key = options.pageKey ? `${options.pageKey}.${entry.id}` : entry.id;
        controller.seedSlice(key, entry.reducer, { id: entry.id, pageKey: options.pageKey });
    }

    let currentMap = composeStore(controller);
    let currentReducer: Reducer = composeReducers(currentMap);
    const rootReducer = (state: any, action: any) => currentReducer(state, action);

    const preloaded = options.preloadedState || {};
    const knownPreloaded: Record<string, any> = {};
    for (const key of Object.keys(preloaded)) {
        if (currentMap[key]) {
            knownPreloaded[key] = preloaded[key];
        } else {
            controller.dropped[key] = preloaded[key];
        }
    }

    const scopeMiddleware = () => (next: any) => (action: any) => {
        if (typeof action !== "function") {
            // A component-level dispatch may already carry its slice key.
            tagAction(action, controller.pageKey);
        }
        return next(action);
    };

    const store = configureStore({
        reducer: rootReducer,
        preloadedState: knownPreloaded,
        devTools: options.devTools !== undefined
            ? options.devTools
            : process.env.NODE_ENV !== "production",
        middleware: (getDefaultMiddleware: any) => getDefaultMiddleware().concat(scopeMiddleware),
    });

    controller.bindStore(store);
    controller.setRecompose(() => {
        currentMap = composeStore(controller);
        currentReducer = composeReducers(currentMap);
        store.replaceReducer(rootReducer);
    });
    attachStoreController(store, controller);
    controller.replayDropped();

    if (options.singleton) {
        setExistingStore(store);
    }

    return { store, controller };
}
