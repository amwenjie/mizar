import { IAppDefinition, IAppRouter, IGetMetaFn, IMetaProps } from "../../interface.js";
import getLogger from "./../utils/logger.js";
import { getPublicPath } from "../utils/getConfig.js";
import handleMeta from "./handleMeta.js";
import PageRouter from "./router/pageRouter.js";
import ApiRouter from "./router/apiRouter.js";
import { assertNoRouteConflicts } from "./router/routeConflicts.js";
import { flattenFullPatterns, normalizeBasePath } from "./router/routePaths.js";
import getApis from "../utils/getApis.js"
import state from "./state.js";
import { mergeAppDefinition } from "./appsConfig.js";
import remoteAssetsController from "./remoteAssetsController.js";

const logger = getLogger().getLogger("server/getRouter");

/**
 * Build the app table. Apps declare their name, client entry, optional basePath
 * (a URL prefix such as "/admin") and routes. Full page URLs are
 * basePath + route path, and ownership is resolved by matching those full
 * patterns (see router/selectApp.ts) — the prefix alone is never the criterion.
 */
export function getPageRouter(
    pageRouterOrApps: any,
    getMeta?: IGetMetaFn | IMetaProps,
): any {
    const publicPath = getPublicPath();
    const isApps = Array.isArray(pageRouterOrApps)
        && pageRouterOrApps.length > 0
        && pageRouterOrApps.every((item: any) => item && Array.isArray(item.router));

    let apps: IAppRouter[];
    if (isApps) {
        apps = (pageRouterOrApps as IAppDefinition[])
            .map((rawApp) => mergeAppDefinition(rawApp))
            .map((app) => ({
                name: app.name,
                basePath: normalizeBasePath(app.basePath),
                entry: app.entry || app.name,
                ssr: app.ssr !== false,
                client: app.client !== false,
                hidden: app.hidden === true,
                pageRouter: app.router,
                // Precompiled once: ownership checks run on every request.
                fullPatterns: flattenFullPatterns(app.router, normalizeBasePath(app.basePath)),
                meta: {
                    ...handleMeta(publicPath, app.meta ?? getMeta),
                },
            }));
    } else {
        // Backward compatibility: a single SPA keeps the old signature
        // bootstrap(server)(pageRouter, meta) and the historical "index" entry.
        apps = [{
            name: "default",
            basePath: "/",
            entry: "index",
            ssr: true,
            client: true,
            hidden: false,
            pageRouter: pageRouterOrApps,
            fullPatterns: flattenFullPatterns(pageRouterOrApps, "/"),
            meta: {
                ...handleMeta(publicPath, getMeta),
            },
        }];
    }
    // A multi-SPA deploy is one website: page URLs are one namespace, so the same
    // URL must not be served by two SPAs. Fail fast with the conflicting paths.
    assertNoRouteConflicts(apps);
    logger.info("apps: ", apps.map(app => ({
        name: app.name,
        entry: app.entry,
        ssr: app.ssr,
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
