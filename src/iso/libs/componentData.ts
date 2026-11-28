import { useEffect, useState } from "react";
import { useStore, useSelector } from "react-redux";
import type { Reducer } from "redux";
import type { IMizarBoot } from "./boot.js";
import { getRemoteComponent } from "./remoteLoaders.js";
import { findReducerEntryByScopedKey } from "./reducerRegistry.js";
import { GLOBAL_DATA_SIGNATURE, globalSliceKey } from "./globalState.js";
import { sanitizeKeyPart } from "./pageScope.js";
import { getStoreController } from "./storeController.js";

declare const IS_SERVER_RUNTIME;

/**
 * A remote component without its own reducer still gets a scoped data slice.
 * The reducer is shared: the pageInit key is handled by the scoped wrapper, so
 * one stateless reducer is enough for every generic slice (and stays stable
 * across renders, which matters for ensureSlice identity checks).
 */
const genericReducer: Reducer = (state: any = {}) => state;
export function createGenericReducer(): Reducer {
    return genericReducer;
}

function stablePart(value: any): string {
    if (value === undefined || value === null) {
        return "";
    }
    if (typeof value !== "object") {
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return JSON.stringify(value);
    }
    const source = value as Record<string, any>;
    return JSON.stringify(Object.keys(source).sort().map((key) => [key, source[key]]));
}

/** Signature used to re-fetch when route params/query change on the same page. */
export function getDataSignature(params: any, query?: any): string {
    return `${stablePart(params)}|${stablePart(query)}`;
}

function splitModuleId(moduleId: string): { remoteName: string; exposeName: string } {
    const slash = moduleId.indexOf("/");
    return slash > 0
        ? { remoteName: moduleId.slice(0, slash), exposeName: moduleId.slice(slash + 1) }
        : { remoteName: moduleId, exposeName: "" };
}

/**
 * Local connected component self-data (SSR + client).
 *
 * - server: controller.readData may throw a promise, so the nearest Suspense
 *   boundary retries after getInitialData resolves;
 * - client: controller.fetchData is installed by the HOST store, so a remote
 *   mizar copy never needs axios/fetch code of its own.
 */
export function useComponentData(options: {
    enabled: boolean;
    component: any;
    reducer?: Reducer;
    sliceKey?: string;
    meta?: any;
    global?: boolean;
}): void {
    const { enabled, component, reducer, sliceKey, meta, global } = options;
    const store = useStore();
    const controller = getStoreController(store);
    const params = (controller && controller.params) || {};
    const query = (controller && controller.query) || {};
    const signature = global ? GLOBAL_DATA_SIGNATURE : getDataSignature(params, query);

    // Server render: must run during render so Suspense can catch the promise.
    if (IS_SERVER_RUNTIME && enabled && controller && controller.readData && sliceKey
        && component && typeof component.getInitialData === "function"
        && controller.getLoaded(sliceKey) !== signature) {
        const result = controller.readData({
            component,
            sliceKey,
            reducer,
            owner: meta && meta.owner,
            global: !!global,
            params,
            query,
            body: {},
        });
        if (result && result.error) {
            console.error("[mizar] component getInitialData failed", sliceKey, result.message);
        }
    }

    useEffect(() => {
        if (IS_SERVER_RUNTIME || !enabled || !controller || !controller.fetchData
            || !sliceKey || !component || typeof component.getInitialData !== "function") {
            return;
        }
        if (controller.getLoaded(sliceKey) === signature) {
            return;
        }
        controller.fetchData({
            component,
            sliceKey,
            reducer,
            owner: meta && meta.owner,
            global: !!global,
            params,
            query,
            body: {},
        }).catch((error) => {
            console.error("[mizar] component getInitialData failed", sliceKey, error);
        });
    }, [enabled, component, controller, global, meta, params, query, reducer, signature, sliceKey]);
}

/**
 * Remote component data hook for the browser. The actual request is executed by
 * the HOST store controller (controller.fetchData); RemoteBoundary in a remote
 * copy only coordinates state/fallback.
 */
export function useRemoteComponentData(options: {
    enabled: boolean;
    component: any;
    sliceKey?: string;
    reducer?: Reducer;
    owner?: string;
    timeout?: number;
    global?: boolean;
}): { data: any; error: any } {
    const { enabled, component, sliceKey, reducer, owner, timeout, global } = options;
    const store = useStore();
    const controller = getStoreController(store);
    const data = useSelector((state: any) => (sliceKey && state ? state[sliceKey] : undefined));
    const [error, setError] = useState<any>(undefined);
    const params = (controller && controller.params) || {};
    const query = (controller && controller.query) || {};
    const signature = global ? GLOBAL_DATA_SIGNATURE : getDataSignature(params, query);

    useEffect(() => {
        if (IS_SERVER_RUNTIME || !enabled || !controller || !controller.fetchData || !sliceKey || !component) {
            return;
        }
        if (controller.getLoaded(sliceKey) === signature) {
            return;
        }
        let alive = true;
        setError(undefined);
        if (typeof component.getInitialData !== "function") {
            controller.setLoaded(sliceKey, signature);
            return;
        }
        controller.fetchData({
            component,
            sliceKey,
            reducer,
            owner,
            global: !!global,
            params,
            query,
            body: {},
            timeout,
        }).catch((cause) => {
            if (alive) {
                setError(cause);
            }
        });
        return () => {
            alive = false;
        };
    }, [component, controller, enabled, global, owner, params, query, reducer, signature, sliceKey, timeout]);

    return { data, error };
}

/**
 * Apply data collected by a page's getInitialData on client navigation.
 * Data keys are already scoped by the page; page's own reducer becomes a base
 * slice, sub-components are mounted as scoped slices.
 */
export function applyPreloadedData(
    store: any,
    pageKey: string,
    pageReducer: string,
    preloadData: Record<string, any>,
): void {
    const controller = getStoreController(store);
    if (!controller || !preloadData) {
        return;
    }
    if (pageReducer) {
        controller.markPage(pageReducer);
    }
    for (const key of Object.keys(preloadData)) {
        if (key !== pageReducer) {
            const entry = findReducerEntryByScopedKey(key, pageKey);
            if (entry && !controller.hasSlice(key)) {
                controller.ensureSlice(key, entry.reducer, { id: entry.id, pageKey });
            }
        }
        if (controller.hasSlice(key) || key === pageReducer) {
            controller.applyData(key, preloadData[key]);
        }
    }
}

/**
 * Before hydration, mount the slices that SSR actually produced for remotes.
 * A connected remote component has __mizarMeta; a non-connected one is known
 * from boot.render.loadedData (its generic data slice).
 */
export function ensureBootSlices(store: any, boot: IMizarBoot | null): void {
    if (!boot) {
        return;
    }
    const controller = getStoreController(store);
    if (!controller) {
        return;
    }
    const loadedData = (boot.render && boot.render.loadedData) || {};
    const used = (boot.remotes && boot.remotes.used) || [];
    for (const moduleId of used) {
        const component = getRemoteComponent(moduleId);
        if (!component) {
            continue;
        }
        const { remoteName, exposeName } = splitModuleId(moduleId);
        const meta = component.__mizarMeta;
        const id = (meta && meta.id) || `${remoteName}.${sanitizeKeyPart(exposeName)}`;
        const global = !!(meta && meta.global);
        const key = global
            ? globalSliceKey(id)
            : (controller.pageKey ? `${controller.pageKey}.${id}` : id);
        const reducer = (meta && meta.reducer)
            || (loadedData[key] !== undefined ? createGenericReducer() : null);
        if (reducer && !controller.hasSlice(key)) {
            controller.ensureSlice(key, reducer, {
                id,
                global,
                pageKey: global ? "" : controller.pageKey,
            });
        }
    }
}
