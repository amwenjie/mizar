import {
    IAppRouter,
    IEntryDescriptor,
    IServerBootstrapOptions,
    IGetMetaFn,
    IMetaProps,
} from "../../interface.js";
import getLogger from "./../utils/logger.js";
import { getPublicPath } from "../utils/getConfig.js";
import handleMeta from "./handleMeta.js";
import PageRouter from "./router/pageRouter.js";
import ApiRouter from "./router/apiRouter.js";
import { assertNoRouteConflicts } from "./router/routeConflicts.js";
import { flattenFullPatterns, normalizeBasePath } from "../../iso/libs/routePaths.js";
import getApis from "../utils/getApis.js"
import state from "./state.js";
import remoteAssetsController from "./remoteAssetsController.js";
import { renderModeFromFlags } from "../../iso/libs/renderMode.js";

const logger = getLogger().getLogger("server/getRouter");

function asEntryList(input: any): IEntryDescriptor[] | null {
    if (!input) {
        return null;
    }
    if (!Array.isArray(input) && Array.isArray(input.routes)) {
        return [input as IEntryDescriptor];
    }
    if (Array.isArray(input)
        && input.length > 0
        && input.every((item: any) => item && Array.isArray(item.routes))) {
        return input as IEntryDescriptor[];
    }
    return null;
}

/**
 * Build the site page graph from Entry descriptors only.
 *
 *   bootstrap(server)([spa1Entry, spa2Entry], meta, { serverRoutes })
 *
 * There is no app table, no flat-routes signature and no implicit "default"
 * entry. A single SPA / MPA is a single Entry (or a Server-entry).
 */
export function getPageRouter(
    entryInput: IEntryDescriptor | IEntryDescriptor[],
    getMeta?: IGetMetaFn | IMetaProps,
    options: IServerBootstrapOptions = {},
): any {
    const entries = asEntryList(entryInput);
    if (!entries || entries.length === 0) {
        throw new Error(
            "[mizar] bootstrap(server) expects defineEntry(...) or an array of Entry descriptors; "
            + "flat routes and { name, router } app tables were removed in v3.",
        );
    }
    const publicPath = getPublicPath();
    const allowRequestOverride = options.renderOverride === true;
    const apps: IAppRouter[] = entries.map((entry, index) => {
        const fallback = entries.length === 1 ? "index" : `entry-${index}`;
        const name = entry.id || entry.name || fallback;
        const render = renderModeFromFlags(entry);
        const basePath = normalizeBasePath(entry.basePath);
        const routes = entry.routes || [];
        const entryName = entry.id || entry.name || fallback;
        if (render !== "server" && !entry.id && !entry.name) {
            logger.warn(
                "entry has no build id; client asset entry falls back to",
                entryName,
                "— alcor should inject the entry id from src/isomorphic/<entry>.ts(x)",
            );
        }
        return {
            name,
            basePath,
            entry: entryName,
            cacheControl: entry.cacheControl,
            render,
            allowRequestOverride,
            pageRouter: routes,
            // Precompiled once: ownership checks run on every request.
            fullPatterns: flattenFullPatterns(routes, basePath),
            meta: {
                ...handleMeta(publicPath, entry.meta ?? getMeta),
            },
        };
    });
    // Server-only routes live in the server route graph only. They are never
    // imported by a client entry, so their page components cannot enter the
    // client bundle. This is the security boundary, not a runtime filter.
    const serverRoutes = Array.isArray(options.serverRoutes) ? options.serverRoutes : [];
    if (serverRoutes.length > 0) {
        apps.push({
            name: "__server__",
            basePath: "/",
            entry: "",
            render: "server",
            allowRequestOverride: false,
            pageRouter: serverRoutes,
            fullPatterns: flattenFullPatterns(serverRoutes, "/"),
            meta: {
                ...handleMeta(publicPath, getMeta),
            },
        });
    }

    // A multi-SPA deploy is one website: page URLs are one namespace, so the same
    // URL must not be served by two SPAs. Fail fast with the conflicting paths.
    assertNoRouteConflicts(apps);
    logger.info("apps: ", apps.map(app => ({
        name: app.name,
        entry: app.entry,
        render: app.render,
        routes: (app.pageRouter || []).map(route => route.path),
    })));
    return new PageRouter(apps);
}

export async function getApiRouter() {
    // Always mounted: the framework ships the on-demand remote-assets endpoint
    // even when the project has no src/server/apis directory.
    const apis = await getApis();
    // The in-process SSR fetch goes through apiController, which looks the path
    // up in state.apis, so framework endpoints must live in the same table.
    state.apis = {
        "/_mizar/remote-assets/:name": { get: remoteAssetsController },
        ...(apis || {}),
    };
    logger.debug("apis: ", state.apis);
    return new ApiRouter();
}
