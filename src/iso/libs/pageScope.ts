import type { RouteMatch } from "react-router-dom";

/**
 * Page scope is a property of the CURRENT STORE, not a React context.
 *
 * A page key must be identical on the server and in the browser. It is derived
 * from the matched route chain only (never from apps.json / SPA name), so a
 * single-SPA deployment without config/apps.json works the same as a multi-SPA
 * deployment:
 *
 *   pageKey = leaf route.name || full route pattern
 *
 * Cross-SPA navigation is a full document request, so a browser store always
 * belongs to exactly one SPA and does not need an app prefix.
 */
export function resolvePageKey(matches: RouteMatch[] | null | undefined): string {
    if (!Array.isArray(matches) || matches.length === 0) {
        return "";
    }
    const leaf: any = matches[matches.length - 1].route;
    if (leaf && typeof leaf.name === "string" && leaf.name) {
        return leaf.name;
    }
    const pattern = matches
        .map((match: any) => match && match.route && match.route.path)
        .filter((path: any) => typeof path === "string" && path && path !== "*")
        .join("/");
    return sanitizeKeyPart(pattern) || "index";
}

export function resolvePageParams(matches: RouteMatch[] | null | undefined): Record<string, any> {
    if (!Array.isArray(matches) || matches.length === 0) {
        return {};
    }
    const leaf: any = matches[matches.length - 1];
    return leaf && leaf.params ? { ...leaf.params } : {};
}

/** Stable characters for store keys; keeps dots/dashes, replaces / : * etc. */
export function sanitizeKeyPart(value: unknown): string {
    return String(value || "").replace(/[^\w.-]/g, "_");
}

/**
 * Page data is reused only for browser history restoration (POP) with the
 * exact same pageKey + params + query signature. A PUSH/REPLACE navigation is
 * a new user action and must re-run getInitialData, even for the same URL.
 */
export function shouldReusePageData(
    navigationType: string,
    pageKey: string,
    signature: string,
    pageLoaded: Record<string, string> | undefined,
): boolean {
    return navigationType === "POP"
        && !!pageKey
        && !!pageLoaded
        && pageLoaded[pageKey] === signature;
}
