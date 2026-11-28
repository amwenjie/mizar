import Express from "express";
import getLogger from "../../utils/logger.js";

const logger = getLogger().getLogger("server/libs/router/notFoundRouter");

export type NotFoundRenderer = string | ((req: Express.Request) => string);

const DEFAULT_NOT_FOUND_HTML =
    '<!DOCTYPE html><html><head><meta charset="utf-8" />'
    + '<meta http-equiv="Content-Type" content="text/html; charset=utf-8" />'
    + '<meta name="viewport" content="width=device-width,initial-scale=1" />'
    + "<title>404 Not Found</title></head><body>404 Not Found</body></html>";

function renderNotFound(req: Express.Request, renderer?: NotFoundRenderer): string {
    if (typeof renderer === "function") {
        try {
            return renderer(req);
        } catch (e) {
            logger.error("custom notFound renderer failed", e);
        }
    }
    if (typeof renderer === "string" && renderer) {
        return renderer;
    }
    return DEFAULT_NOT_FOUND_HTML;
}

/**
 * Terminal 404.
 *
 * bootstrap always registers this AFTER every page route, so a URL that no app
 * owns (and that no app's catch-all claims) gets a real HTTP 404 instead of a
 * page document. It is intentionally NOT injected into any app's route table:
 * doing so would swallow cross-SPA navigation and break hydration.
 */
export default function createNotFoundRouter(): Express.Router {
    const router = Express.Router();
    router.use((req: Express.Request, res: Express.Response) => {
        if (res.headersSent) {
            return;
        }
        res.status(404);
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Cache-Control", "private, no-store");
        res.setHeader("X-Robots-Tag", "noindex");
        const renderer: NotFoundRenderer | undefined = req.app?.locals?.mizarNotFound;
        logger.debug("terminal 404", req.originalUrl);
        res.end(renderNotFound(req, renderer));
    });
    return router;
}

export { DEFAULT_NOT_FOUND_HTML };
