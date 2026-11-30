import Express from "express";
import { matchRoutes } from "react-router-dom";
import type { IAppRouter } from "../../../interface.js";
import getPathForRouterMatch from "../../utils/getPathForRouterMatch.js";
import getRequestUrl from "../../utils/getRequestUrl.js";
import getLogger from "../../utils/logger.js";
import { getErrorPageRenderString, getResponsePage, streamResponsePage } from "../pageRender.js";
import Router from "./index.js";
import { isCatchAllRoute, stripBase } from "../../../iso/libs/routePaths.js";
import { selectApp } from "./selectApp.js";
import { resolvePageKey } from "../../../iso/libs/pageScope.js";
import { resolveRenderMode } from "../../../iso/libs/renderMode.js";

const logger = getLogger().getLogger("server/libs/router/pageRouter");

class PageRouter extends Router {
    private apps: IAppRouter[];

    protected router: Express.Router = Express.Router();

    public constructor(apps: IAppRouter[]) {
        super();
        this.apps = apps;
    }

    public setRouter() {
        this.router.use(async (req: Express.Request, res: Express.Response, next: Express.NextFunction) => {
            try {
                const originalUrl: string = getRequestUrl(req);
                const pathname: string = getPathForRouterMatch(originalUrl);
                const app = selectApp(this.apps, pathname);
                if (!app) {
                    next();
                    return;
                }
                const appPath = stripBase(pathname, app.basePath);
                const matchedRoute = matchRoutes(app.pageRouter, appPath);

                logger.debug("page", {
                    originalUrl,
                    app: app.name,
                    basePath: app.basePath,
                    appPath,
                    matched: !!matchedRoute,
                });

                if (!matchedRoute) {
                    next();
                    return;
                }
                const pageKey = resolvePageKey(matchedRoute);
                const leafRoute: any = matchedRoute[matchedRoute.length - 1].route;
                const renderMode = resolveRenderMode(app, leafRoute, req.query || {});
                const isNotFound = isCatchAllRoute(leafRoute);
                res.status(isNotFound ? 404 : 200);
                res.setHeader("Content-Type", "text/html; charset=utf-8");
                if (renderMode === "server") {
                    res.setHeader("Cache-Control", app.cacheControl || "private, no-store");
                    res.setHeader("X-Robots-Tag", "noindex");
                }
                logger.debug("renderMode", { app: app.name, renderMode, pathname });
                const query: any = req.query || {};
                if (query.__stream === "1") {
                    await streamResponsePage(req, res, app, matchedRoute[matchedRoute.length - 1], pageKey);
                    logger.debug("streaming HTML 已响应");
                    return;
                }
                const html = await getResponsePage(req, res, app, matchedRoute[matchedRoute.length - 1], pageKey);
                logger.debug("HTML 准备完成，准备响应页面给客户端");
                res.end(html);
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                const stack = err instanceof Error ? err.stack : undefined;
                logger.error("服务端路由处理时出现异常: ", message, " ; stack: ", stack);
                if (res.headersSent) {
                    if (!res.writableEnded) {
                        res.end();
                    }
                    return;
                }
                res.status(500).setHeader("Content-Type", "text/html; charset=utf-8");
                res.end(getErrorPageRenderString(), "utf-8");
            }
        });
    }
}

export default PageRouter;
