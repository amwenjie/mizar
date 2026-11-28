import fs from "fs-extra";
import path from "node:path";
import type { IAppDefinition } from "../../interface.js";
import getLogger from "../utils/logger.js";

const logger = getLogger().getLogger("server/libs/appsConfig");
let cachedApps: any[] | null = null;

export function loadAppsConfig(): any[] {
    if (cachedApps) {
        return cachedApps;
    }
    const file = path.resolve("./config/apps.json");
    if (!fs.existsSync(file)) {
        cachedApps = [];
        return cachedApps;
    }
    try {
        const raw = fs.readJSONSync(file);
        cachedApps = Array.isArray(raw) ? raw : (raw.apps || []);
    } catch (e) {
        logger.error("read config/apps.json failed", e);
        cachedApps = [];
    }
    return cachedApps;
}

/**
 * Merge server-side app definition (name + router + optional overrides) with
 * config/apps.json. This keeps basePath/entry/ssr/client/hidden in one place and
 * avoids duplicating build metadata in src/server/index.ts.
 */
export function mergeAppDefinition(app: IAppDefinition): IAppDefinition {
    const config = loadAppsConfig().find(item => item.name === app.name);
    if (!config) {
        return app;
    }
    return {
        ...config,
        ...app,
        basePath: app.basePath ?? config.basePath,
        entry: app.entry ?? config.entry,
        ssr: app.ssr ?? config.ssr,
        client: app.client ?? config.client,
        hidden: app.hidden ?? config.hidden,
        cacheControl: app.cacheControl ?? config.cacheControl,
        router: app.router,
    };
}
