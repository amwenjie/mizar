import { matchPath, matchRoutes } from "react-router-dom";
import type { IPageRouter } from "../../interface.js";
import {
    normalizeBasePath,
    stripBase,
    stripPrefix,
} from "./routePaths.js";

/**
 * Client-side navigation model.
 *
 * The browser only knows the CURRENT entry's route table. The user's own route
 * configuration decides:
 *   - if the router matches (including a `*` catch-all the user configured),
 *     navigation stays in the browser;
 *   - if the router cannot match at all, navigation becomes a full document
 *     request and the server selects the owning entry or returns 404.
 *
 * The framework never reinterprets a catch-all as "ask the server"; that would
 * make cross-entry behavior depend on whether the user happened to add `*`.
 * This keeps the browser route table minimal (minimum data principle).
 */
export interface INavigationContext {
    router: IPageRouter[];
    /** Reverse-proxy prefix visible to the browser, e.g. "/myapp". */
    externalBase?: string;
    /** Current entry basePath, e.g. "/admin". */
    spaBase?: string;
    /** "server" (default) sends unhandled URLs to the server; "client" keeps them local. */
    mode?: "server" | "client";
}

let currentRouter: IPageRouter[] = [];
let externalBase = "/";
let spaBase = "/";
let navigationMode: "server" | "client" = "server";

export function setNavigationContext(context: INavigationContext): void {
    currentRouter = Array.isArray(context.router) ? context.router : [];
    externalBase = normalizeBasePath(context.externalBase || "/");
    spaBase = normalizeBasePath(context.spaBase || "/");
    navigationMode = context.mode === "client" ? "client" : "server";
}

export function matchesPattern(pattern: string, pathname: string): boolean {
    try {
        return !!matchPath({ path: pattern, end: true }, pathname);
    } catch (e) {
        return false;
    }
}

function splitUrlSuffix(value: string): { pathname: string; suffix: string } {
    const queryIndex = value.indexOf("?");
    const hashIndex = value.indexOf("#");
    let cut = value.length;
    if (queryIndex > -1) {
        cut = Math.min(cut, queryIndex);
    }
    if (hashIndex > -1) {
        cut = Math.min(cut, hashIndex);
    }
    return { pathname: value.slice(0, cut), suffix: value.slice(cut) };
}

/** Strip the reverse-proxy prefix and the app basePath, preserving ?query#hash. */
export function toAppRelativePath(value: string): string {
    if (!value) {
        return "/";
    }
    const { pathname, suffix } = splitUrlSuffix(value);
    let result = stripPrefix(pathname, externalBase);
    result = stripBase(result, spaBase);
    if (!result.startsWith("/")) {
        result = `/${result}`;
    }
    return `${result}${suffix}`;
}

/**
 * true when the current entry's router can render this URL in the browser.
 *
 * This is intentionally a pure route match: if the user configured `*` -> 404,
 * a cross-SPA URL matches that catch-all and stays in the browser (showing the
 * user's 404). The framework does NOT reinterpret a catch-all as "let the
 * server decide" — user route configuration wins.
 *
 * Only a URL that the current router cannot match at all becomes a full
 * document request, where the server selects the owning entry or returns 404.
 */
export function canClientHandle(
    fullPathname: string,
    router: IPageRouter[] = currentRouter,
): boolean {
    if (navigationMode === "client") {
        return true;
    }
    if (!Array.isArray(router) || router.length === 0) {
        return false;
    }
    // matchRoutes expects a pathname, not a URL with ?query#hash.
    const { pathname } = splitUrlSuffix(fullPathname);
    const appPath = toAppRelativePath(pathname);
    let branch;
    try {
        branch = matchRoutes(router, appPath);
    } catch (e) {
        return false;
    }
    return !!branch && branch.length > 0;
}

/**
 * Navigate to a full page URL:
 *   - current app can render it -> client-side react-router navigation;
 *   - otherwise -> full document request (server selects the app / 404).
 */
export function navigateTo(pathname: string, navigate?: (to: string) => void): void {
    if (!pathname) {
        return;
    }
    if (/^(?:[a-z]+:)?\/\//i.test(pathname) || pathname.startsWith("mailto:") || pathname.startsWith("tel:")) {
        window.location.assign(pathname);
        return;
    }
    if (canClientHandle(pathname) && typeof navigate === "function") {
        navigate(toAppRelativePath(pathname));
        return;
    }
    window.location.assign(pathname);
}


