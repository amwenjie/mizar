import { matchRoutes, type RouteObject } from "react-router-dom";

type LoadableLike = {
    load?: () => Promise<any>;
    preload?: () => Promise<any>;
};

const loadables: LoadableLike[] = [];

/**
 * Await a loadable's resolution. `preload()` is fire-and-forget in
 * @loadable/component (it calls `load()` but returns undefined), so it must not
 * be awaited: doing so returns before the page module is evaluated, and the
 * loadable then renders its fallback (null) during hydration while the server
 * already rendered the real content. `load()` returns the actual promise.
 */
async function resolveLoadable(type: LoadableLike): Promise<void> {
    if (typeof type.load === "function") {
        await type.load();
        return;
    }
    if (typeof type.preload === "function") {
        await type.preload();
    }
}

/**
 * Register a client-side loadable (including a Module Federation remote) that
 * must be resolved before hydration. This keeps SSR output and the first
 * client render identical for remote components.
 */
export function registerLoadablePreload(component: LoadableLike) {
    if (component && typeof component.load === "function" && !loadables.includes(component)) {
        loadables.push(component);
    }
}

export async function preloadLoadables() {
    await Promise.all(loadables.map(async (component) => {
        try {
            await component.load!();
        } catch (e) {
            // A remote may be offline. The page still hydrates; its own
            // fallback/boundary handles the unavailable component.
            console.error("loadable preload failed", e);
        }
    }));
}

/**
 * Preload the loadable components of the currently matched route.
 *
 * A loadable page is only evaluated when it is first rendered. Without this,
 * its `defineStateful()` (and therefore its reducer) runs *after* the client store was
 * created, so `__PRELOADED_STATE__[reducerName]` is an unknown key and is
 * dropped (`Unexpected key ... found in preloadedState`) — the page then
 * hydrates with the reducer's initial state instead of the SSR data.
 *
 * Preloading is the same step the server performs before `getInitialData`.
 */
export async function preloadRouteLoadables(
    pageRouter: RouteObject[],
    basename?: string,
): Promise<void> {
    if (typeof window === "undefined" || !Array.isArray(pageRouter)) {
        return;
    }
    const pathname = window.location.pathname || "/";
    let appPath = pathname;
    if (basename && basename !== "/" && pathname.startsWith(basename)) {
        appPath = pathname.slice(basename.length) || "/";
    }
    let matched;
    try {
        matched = matchRoutes(pageRouter, appPath);
    } catch (e) {
        console.error("route preload: matchRoutes failed", e);
        return;
    }
    if (!matched || matched.length === 0) {
        return;
    }
    await Promise.all(matched.map(async (branch) => {
        const element: any = (branch.route as any).element;
        const type = element && element.type;
        if (!type) {
            return;
        }
        try {
            await resolveLoadable(type);
        } catch (e) {
            console.error("route preload failed", e);
        }
    }));
}
