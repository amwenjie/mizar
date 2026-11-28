import { matchPath, matchRoutes } from "react-router-dom";
import type { IPageRouter } from "../../interface.js";
import { getBootApp } from "./boot.js";
import {
    isCatchAllRoute,
    normalizeBasePath,
    stripBase,
    stripPrefix,
} from "./routePaths.js";

/**
 * Client-side navigation model.
 *
 * The browser only knows the CURRENT app's router. A URL that the current
 * router cannot fully match (including a match on the app's catch-all) is not
 * handled in the browser: it becomes a full document request and the server
 * decides which app owns it, or returns a 404.
 *
 * This is what makes all of the following true without shipping the whole site
 * route table to the browser:
 *   - basePath is optional and never the same/cross-SPA criterion;
 *   - a cross-SPA jump works even when the current app declares a 404 route;
 *   - an unknown URL gets an HTTP status from the server, not a client 404.
 */
export interface INavigationContext {
    router: IPageRouter[];
    /** Reverse-proxy prefix visible to the browser, e.g. "/myapp". */
    externalBase?: string;
    /** Current app basePath from apps.json, e.g. "/admin". */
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

export function getCurrentRouter(): IPageRouter[] {
    return currentRouter;
}

export function getCurrentAppName(): string {
    return getBootApp().name;
}

/** The current app's URL prefix (its basePath), "/" when it has none. */
export function getCurrentBasePath(): string {
    return spaBase !== "/" ? spaBase : normalizeBasePath(getBootApp().base || "/");
}

export function getExternalBasePath(): string {
    return externalBase;
}

/** @deprecated The browser no longer receives the whole site route table. */
export interface IClientApp {
    name: string;
    basePath?: string;
    routes?: string[];
}

/** @deprecated Always empty; kept for source compatibility. */
export function getClientApps(): IClientApp[] {
    return [];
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
 * true when the current app's router can render this URL in the browser.
 * A catch-all match is NOT "handled": it means the server must decide (other
 * app, or 404 with a real HTTP status).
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
    if (!branch || branch.length === 0) {
        return false;
    }
    const leaf = branch[branch.length - 1].route;
    return !isCatchAllRoute(leaf);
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

/** @deprecated The browser no longer knows other apps' routes. */
export function getAppByPath(_pathname: string): IClientApp | null {
    return null;
}

/** @deprecated The browser no longer knows other apps' routes. */
export function isCrossAppPath(_pathname: string): boolean {
    return false;
}

/** Set by bootstrap; server-rendered 404 pages must not be redirected again. */
export function isServerNavigationMode(): boolean {
    return navigationMode === "server";
}
