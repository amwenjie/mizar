import type { IPageRouter } from "../../interface.js";

/**
 * Route/URL helpers shared by the server (ownership, conflicts, SSR) and the
 * browser (navigation classification, hydration).
 *
 * An app's full page URL = optional external reverse-proxy prefix + its optional
 * basePath + its route path. A basePath is only a prefix convenience: ownership
 * and same/cross-SPA decisions always compare the FULL URL against the route
 * patterns, never against the prefix alone.
 */

export function normalizeBasePath(basePath = "/"): string {
    if (!basePath) {
        return "/";
    }
    let result = basePath.startsWith("/") ? basePath : `/${basePath}`;
    if (result.length > 1 && result.endsWith("/")) {
        result = result.slice(0, -1);
    }
    return result;
}

export function isCatchAllRoute(route: any): boolean {
    return !!route && (
        route.path === "*"
        || route.notFound === true
        || route.name === "NotFound"
    );
}

/** Join a URL prefix with a child path; "/" stays idempotent. */
export function joinUrl(prefix: string, routePath: string): string {
    const base = prefix && prefix !== "/" ? prefix.replace(/\/+$/, "") : "";
    const child = routePath || "";
    if (!base) {
        return child || "/";
    }
    if (!child || child === "/") {
        return base;
    }
    return `${base}/${child.replace(/^\/+/, "")}`;
}

/** Strip an app basePath from a full path (app-relative path for react-router). */
export function stripBase(pathname: string, basePath: string): string {
    if (!basePath || basePath === "/") {
        return pathname;
    }
    if (pathname === basePath) {
        return "/";
    }
    if (pathname.startsWith(basePath + "/")) {
        return pathname.slice(basePath.length);
    }
    return pathname;
}

/** Strip a URL prefix (reverse-proxy basename) from a full path. */
export function stripPrefix(pathname: string, prefix: string): string {
    return stripBase(pathname, prefix);
}

/**
 * First literal segment of a full route pattern, or "*" when the first segment
 * is dynamic. Used to build the ownership lookup index.
 */
export function getFirstSegment(pattern: string): string {
    const withoutQuery = (pattern || "").split("?")[0];
    const trimmed = withoutQuery.replace(/^\/+/, "");
    const segment = trimmed.split("/")[0] || "";
    if (!segment || segment.includes(":") || segment.includes("*")) {
        return "*";
    }
    return segment;
}

/**
 * All ownership patterns of a route table, basePath included. Catch-all routes
 * never own a URL and are skipped. Nested routes are composed with their parents
 * so the result is a flat set of full URL patterns.
 */
export function flattenFullPatterns(
    routes: IPageRouter[],
    basePath = "/",
    parentPath = "",
): string[] {
    const result: string[] = [];
    for (const route of (routes || []) as any[]) {
        if (!route || typeof route.path !== "string") {
            continue;
        }
        const catchAll = isCatchAllRoute(route);
        const composed = catchAll ? parentPath : joinUrl(parentPath, route.path);
        if (!catchAll) {
            result.push(joinUrl(basePath, composed));
        }
        if (Array.isArray(route.children)) {
            result.push(...flattenFullPatterns(route.children, basePath, composed));
        }
    }
    return result;
}
