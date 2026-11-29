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
    // Explicit route semantics only. A page named "NotFound" with a concrete
    // path is a normal page; `name` must never change routing/status behavior.
    return !!route && (
        route.path === "*"
        || route.notFound === true
    );
}

/**
 * Browser route table: server-only pages are not registered on the client.
 * A navigation to such a URL therefore falls through to a full document
 * request, which is exactly the intended server-only behavior.
 */
export function filterClientRoutes(routes: IPageRouter[], parentServerOnly = false): IPageRouter[] {
    const result: IPageRouter[] = [];
    for (const route of (routes || []) as IPageRouter[]) {
        if (!route) {
            continue;
        }
        if (parentServerOnly || route.render === "server") {
            continue;
        }
        let next: IPageRouter = route;
        if (Array.isArray(route.children)) {
            const children = filterClientRoutes(route.children, false);
            if (children.length === 0 && !route.element) {
                continue;
            }
            if (children.length !== route.children.length) {
                next = { ...(route as any), children } as IPageRouter;
            }
        }
        result.push(next);
    }
    return result;
}

/**
 * The two URL views of one request (docs/框架设计宪法.md §5):
 *   - externalBase: reverse-proxy prefix visible to the browser;
 *   - basePath:     the entry's route prefix, present on both sides;
 *   - path:         the app-relative route path.
 */
export interface IUrlView {
    externalBase: string;
    basePath: string;
    path: string;
}

export function createUrlView(input: {
    pathname: string;
    externalBase?: string;
    basePath?: string;
}): IUrlView {
    const externalBase = normalizeBasePath(input.externalBase || "/");
    const basePath = normalizeBasePath(input.basePath || "/");
    const pathname = input.pathname || "/";
    const withoutExternal = stripPrefix(pathname, externalBase);
    const path = stripBase(withoutExternal, basePath) || "/";
    return {
        externalBase,
        basePath,
        path: path.startsWith("/") ? path : `/${path}`,
    };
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
