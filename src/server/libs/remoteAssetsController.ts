import type { Request, Response } from "express";
import { getPublicRemote } from "./remotesConfig.js";

/**
 * On-demand remote asset info: GET /api/_mizar/remote-assets/:name
 *
 * Pages inline only the remotes they actually rendered during SSR. When a
 * client-side navigation mounts a remote for the first time, RemoteBoundary
 * fetches this endpoint once and caches the result.
 */
export default function remoteAssetsController(req: Request, res: Response): void {
    const name = String(req.params.name || "");
    const remote = getPublicRemote(name);
    if (!remote) {
        res.status(404).json({ error: `remote "${name}" is not configured` });
        return;
    }
    res.setHeader("Cache-Control", "no-cache");
    res.json(remote);
}
