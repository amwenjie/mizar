import type { IRemoteManifest } from "./remoteRegistry.js";
import { withTimeout } from "../../iso/libs/withTimeout.js";
import getLogger from "../utils/logger.js";

const logger = getLogger().getLogger("server/libs/remoteManifest");

/** Derive the manifest URL next to a remote entry file. */
export function deriveManifestUrl(entryUrl: string | URL): URL | null {
    const href = typeof entryUrl === "string" ? entryUrl : entryUrl.href;
    if (!/\.js($|\?)/.test(href)) {
        return null;
    }
    return new URL(href.replace(/\.js($|\?)/, ".manifest.json$1"));
}

/**
 * Fetch a remote manifest. Failure is non-fatal: the caller keeps the
 * descriptor/config fallback and the remote remains loadable/fallback-able.
 */
export async function fetchRemoteManifest(
    name: string,
    url: URL | string,
    timeout: number,
    fallback?: IRemoteManifest,
): Promise<IRemoteManifest | undefined> {
    const href = typeof url === "string" ? url : url.href;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    (timer as any).unref?.();
    try {
        const response = await fetch(href, { signal: controller.signal });
        if (!response.ok) {
            logger.debug("remote manifest unavailable", name, href, response.status);
            return fallback;
        }
        const manifest = await withTimeout(response.json(), timeout, "remote manifest body");
        logger.debug("remote manifest loaded", name, href);
        return manifest as IRemoteManifest;
    } catch (e) {
        logger.debug("remote manifest skipped", name, href, e instanceof Error ? e.message : String(e));
        return fallback;
    } finally {
        clearTimeout(timer);
    }
}
