import getLogger from "./utils/logger.js";
import WebServer from "./index.js";
import { getApiRouter, getPageRouter } from "./libs/getRouter.js";
import { getRemoteCspSources, loadRemotesFromConfig } from "./libs/remotesConfig.js";
import { getRemoteExposeComponent } from "./libs/remoteRegistry.js";
import createNotFoundRouter from "./libs/router/notFoundRouter.js";
import { assertNoReducerConflicts } from "../iso/libs/metaCollector.js";
import { registerRemoteComponent } from "../iso/libs/remoteLoaders.js";
import type {
    IEntryDescriptor,
    IPageRouter,
    IServerBootstrapOptions,
    IGetMetaFn,
    IMetaProps,
} from "../interface.js";

const logger = getLogger().getLogger("server/boostrap");

/**
 * Register every loaded remote expose into the shared registry that the server
 * side of <RemoteBoundary /> reads. No generated shim/alias is involved.
 */
function registerServerRemoteComponents(loaded: Awaited<ReturnType<typeof loadRemotesFromConfig>>): void {
    for (const remote of loaded) {
        if (remote.status !== "ready" || !remote.module) {
            continue;
        }
        const exposes = Object.keys(remote.manifest?.client?.exposes || {});
        if (exposes.length === 0) {
            exposes.push(...Object.keys(remote.module).filter(key => !key.startsWith("__")));
        }
        for (const expose of exposes) {
            const component = getRemoteExposeComponent(remote.name, expose);
            if (component) {
                registerRemoteComponent(`${remote.name}/${expose}`, component);
            }
        }
    }
}

export function bootstrap(server: WebServer = new WebServer()) {
    return async function (
        pageRouter: IEntryDescriptor | IEntryDescriptor[],
        getMeta?: IGetMetaFn | IMetaProps,
        options: IServerBootstrapOptions = {},
    ): Promise<WebServer | undefined> {
        try {
            // All app routers have been imported by the server entry before this
            // call, so duplicate reducer names are detectable here.
            assertNoReducerConflicts();

            // Runtime remotes: read config/configure.json federation.remotes,
            // fetch each remote manifest (server entry / exposes / CSS), and load
            // every server entry. A remote failure never blocks startup.
            try {
                const remotes = await loadRemotesFromConfig();
                if (server && server.app) {
                    server.app.locals.remotes = remotes;
                }
                registerServerRemoteComponents(remotes);
                server.addCspSources(getRemoteCspSources());
            } catch (e) {
                logger.error("load remotes failed (server continues)", e);
            }

            const apiRouter = await getApiRouter();
            if (apiRouter) {
                server.useRouter(apiRouter.getRouter());
            }

            const renderOverride = options.renderOverride
                ?? (server && typeof (server as any).isNotSSROptionEnabled === "function"
                    ? (server as any).isNotSSROptionEnabled()
                    : false);
            const pr = await getPageRouter(pageRouter, getMeta, {
                ...options,
                renderOverride,
            });
            server.useRouter(pr.getRouter());
            // Terminal 404: automatically appended after every page route. It
            // never enters an app's route table, so cross-SPA navigation and
            // hydration are unaffected.
            server.useRouter(createNotFoundRouter());

            await server.bootstrapAsync();
            return server;
        } catch (e) {
            logger.error("启动错误", e);
        }
    };
}
