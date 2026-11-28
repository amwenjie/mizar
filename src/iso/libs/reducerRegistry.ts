import type { Reducer } from "redux";
import { pageInit } from "../../config/index.js";
import {
    PAGE_SCOPE_TAG,
    getExistingStore,
    getStoreController,
    type IMizarStoreController,
} from "./storeController.js";

/**
 * Local (host app) reducer registry.
 *
 * This module deliberately has NO data-fetching imports: `connect` imports it
 * from every bundle (including a remote container). A remote build must not
 * pull axios/fetch/page-data code just because it calls connect().
 *
 * Remote component reducers are NOT registered here. RemoteBoundary reads the
 * component's `__mizarMeta` and mounts the reducer on the host store through
 * the store controller.
 */
export interface IReducerEntry {
    id: string;
    reducer: Reducer;
    component: any;
    subComponents?: any[];
    /** One slice per app, retained across client-side page navigation. */
    global?: boolean;
    /** Existing app-dimension filter for `src/isomorphic/apps/<app>/` builds. */
    app?: string;
}

const entries = new Map<string, IReducerEntry>();
const conflicts: { reducerName: string; first: any; second: any }[] = [];

function appOf(id: string): string | undefined {
    if (!id || id.startsWith("__") || !id.includes(".")) {
        return undefined;
    }
    return id.slice(0, id.indexOf("."));
}

export function registerReducerConflict(reducerName: string, first: any, second: any): void {
    conflicts.push({ reducerName, first, second });
}

export function assertNoReducerConflicts(): void {
    if (conflicts.length === 0) {
        return;
    }
    const detail = conflicts.map((item) => {
        const firstName = item.first && (item.first.displayName || item.first.name) || "unknown";
        const secondName = item.second && (item.second.displayName || item.second.name) || "unknown";
        return `${item.reducerName}: ${firstName} vs ${secondName}`;
    }).join("; ");
    throw new Error(`mizar reducer name conflict detected: ${detail}`);
}

export function registerRedux(
    reducer: Reducer,
    reducerName: string,
    component: any,
    subComponents?: any[],
    options: { global?: boolean } = {},
): void {
    if (!reducerName || !reducer) {
        return;
    }
    const existing = entries.get(reducerName);
    if (existing && existing.component !== component) {
        // Same name, different component: keep the first registration and let
        // the server fail fast with a readable message.
        registerReducerConflict(reducerName, existing.component, component);
        return;
    }
    const entry: IReducerEntry = {
        id: reducerName,
        reducer,
        component,
        subComponents,
        global: !!options.global,
        app: appOf(reducerName),
    };
    entries.set(reducerName, entry);

    const store = getExistingStore();
    const controller = getStoreController(store);
    if (controller) {
        controller.registerLocalReducer(reducerName, reducer, !!options.global);
    }
}

export function getReducerEntry(id: string): IReducerEntry | undefined {
    return entries.get(id);
}

export function listReducerEntries(appId?: string): IReducerEntry[] {
    const result: IReducerEntry[] = [];
    for (const entry of entries.values()) {
        if (appId && entry.app && entry.app !== appId) {
            continue;
        }
        result.push(entry);
    }
    return result;
}

/**
 * Find the registry entry for the scoped key `<pageKey>.<id>`.
 * Used when client-side navigation applies data collected by page getInitialData.
 */
export function findReducerEntryByScopedKey(key: string, pageKey: string): IReducerEntry | undefined {
    if (!key) {
        return undefined;
    }
    if (pageKey && key.startsWith(`${pageKey}.`)) {
        const id = key.slice(pageKey.length + 1);
        return entries.get(id);
    }
    return entries.get(key);
}

function metaIdOf(component: any): string {
    if (!component) {
        return "";
    }
    const direct = component.__mizarMeta || component.__mizarMetaId;
    if (direct && typeof direct === "object" && direct.id) {
        return direct.id;
    }
    const type = component.type;
    const typeMeta = type && type.__mizarMeta;
    return typeMeta && typeMeta.id ? typeMeta.id : "";
}

/**
 * Entries matching a route element / sub-component.
 * Route `name` wins (O(1)); component identity is the fallback.
 */
export function findReducerEntries(component: any, targetName?: string): IReducerEntry[] {
    const matches: IReducerEntry[] = [];
    const push = (entry?: IReducerEntry) => {
        if (entry && !matches.includes(entry)) {
            matches.push(entry);
        }
    };
    if (targetName) {
        push(entries.get(targetName));
    }
    const metaId = metaIdOf(component);
    if (metaId) {
        push(entries.get(metaId));
    }
    if (component) {
        const type = component.type;
        for (const entry of entries.values()) {
            if (entry.component === component || entry.component === type) {
                push(entry);
            }
        }
    }
    return matches;
}

function wrapReducer(
    reducer: Reducer,
    key: string,
    guard: boolean,
    pageKey?: string,
): Reducer {
    return (state: any, action: any) => {
        if (guard && pageKey) {
            const tag = action && action[PAGE_SCOPE_TAG];
            if (typeof tag === "string" && tag !== key && tag !== pageKey) {
                return state;
            }
        }
        if (action && typeof action.type === "string" && action.type.startsWith(pageInit)) {
            if (action.type !== `${pageInit}${key}`) {
                return state;
            }
            const data = action.data;
            if (data !== undefined && data !== null && typeof data === "object") {
                return { ...(state || {}), ...data };
            }
            return data === undefined ? state : data;
        }
        return reducer(state, action);
    };
}

/**
 * Build the store reducer map for the controller's current composition:
 * framework reducers (__ prefix), page base reducers, and explicitly mounted
 * page-scoped slices.
 *
 * Local component reducers are mounted as explicit slices by createPageStore /
 * registerLocalReducer, NOT auto-keyed from the mutable current pageKey. That
 * keeps retained slices stable across client-side navigation.
 */
export function composeStore(
    scope: Pick<IMizarStoreController, "appId" | "baseReducers" | "slices">,
): Record<string, Reducer> {
    const map: Record<string, Reducer> = {};
    for (const entry of entries.values()) {
        if (scope.appId && entry.app && entry.app !== scope.appId) {
            continue;
        }
        if (entry.id.startsWith("__")) {
            map[entry.id] = wrapReducer(entry.reducer, entry.id, false);
            continue;
        }
        if (scope.baseReducers.has(entry.id)) {
            map[entry.id] = wrapReducer(entry.reducer, entry.id, false);
        }
    }
    for (const [key, slice] of scope.slices) {
        if (!map[key]) {
            map[key] = wrapReducer(slice.reducer, key, true, slice.pageKey);
        }
    }
    return map;
}

/**
 * combineReducers without the "unexpected key" warning: unknown previous state
 * keys are dropped, because a client navigation intentionally keeps only the
 * slices that are still mounted.
 */
export function composeReducers(map: Record<string, Reducer>): Reducer {
    const keys = Object.keys(map);
    if (keys.length === 0) {
        return (state: any = {}) => state;
    }
    return (state: any = {}, action: any) => {
        let changed = false;
        const next: Record<string, any> = {};
        for (const key of keys) {
            const previous = state ? state[key] : undefined;
            const value = map[key](previous, action);
            next[key] = value;
            if (value !== previous) {
                changed = true;
            }
        }
        return changed ? next : state;
    };
}

/** Test/diagnostics helper. */
export function listRegisteredReducerNames(): string[] {
    return Array.from(entries.keys());
}
