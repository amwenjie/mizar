import type { Request } from "express";

/**
 * Express normally sets originalUrl, but mocks/adapters may not. All routing
 * decisions must still get a usable path instead of crashing on undefined.
 */
export default function getRequestUrl(req: Partial<Request> | undefined): string {
    const raw = req && (req.originalUrl || req.url);
    if (typeof raw !== "string" || raw.length === 0) {
        return "/";
    }
    return raw.startsWith("/") ? raw : `/${raw}`;
}
