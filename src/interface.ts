import type { AxiosRequestConfig } from "axios";
import { IRouterHandler, Router } from "express";
import type { ReactNode } from "react";
import { RouteObject, type Params} from "react-router-dom";
export interface IGetMetaFn {
    (): IMetaProps;
}

export interface IDynamicRoute {
    [path: string]: IDynamicRoute | {
        [method: string]: Function | any;
    };
}

export interface IAppConf {
    name: string;
    port: number;
    assetsPathPrefix?: string;
    cdn?: string;
}

export interface IInitialRenderData {
    preloadData: any;
    pageReducerName: string;
    pageComName: string;
    // meta?: any;
}

export interface IMetaProps {
    title?: string;
    keywords?: string;
    description?: string;
    favicon?: string;
    styles?: (string|JSX.Element)[];
    scripts?: (string|JSX.Element)[];
    links?: (string|JSX.Element)[];
    metas?: JSX.Element[];
    calcRootFontSize?: number | (() => void);
    loading?: boolean | object;
}

export interface IRootContainerProps {
    initialState?: object;
    publicPath?: string;
    children?: any;
    meta?: IMetaProps;
    assetsMap?: string[];
    isCSR?: boolean;
}

/** Per-page render mode. See docs/框架设计宪法.md §6. */
export type IRenderMode = "server" | "hydrate" | "csr";

export type IPageRouter = RouteObject & {
    caseSensitive?: boolean;
    children?: IPageRouter[];
    path?: string;
    name?: string;
    /**
     * Page-level render override. `server` = SSR only (no client bundle/hydration);
     * `csr` = shell + client render; `hydrate` = SSR + hydration.
     * Undefined inherits the entry/site default.
     */
    render?: IRenderMode;
    /** Marks a catch-all route as the app's 404 page. */
    notFound?: boolean;
    element?: React.ReactNode; // | LoadableComponent<DefaultComponent<any>>;
}
// {
//     caseSensitive?: boolean;
//     children?: IPageRouter[];
//     element?: React.ReactNode;
//     path?: string;
//     name?: string;
// }

/**
 * One SPA served by the same webserver. All apps share one website URL namespace:
 * every app declares its page routes, and the server selects the owning app by
 * matching the request URL against the full route patterns (basePath included).
 * basePath is OPTIONAL: it only prefixes this app's routes (e.g. "/admin"), and
 * it is never used as the same/cross-SPA criterion. The client entry is built as
 * a separate webpack entry.
 */
/**
 * The topology unit of the framework (see docs/框架设计宪法.md §3.2).
 *
 * An entry module default-exports this descriptor:
 *
 *   export default defineEntry({ routes, basePath, render });
 *
 * It is NOT an "app": there is no runtime app identity, no required name, and
 * no separate config table. The server derives the site route table from the
 * union of all entries, and selects the client asset entry from the matched
 * entry. `id` is build metadata (normally injected by alcor from the file path);
 * `name` is a diagnostic label only.
 */
export interface IEntryDescriptor {
    /** Build-time entry id (normally injected by alcor). Never a routing key. */
    id?: string;
    /** Human-readable label only. Never used for routing or data keys. */
    name?: string;
    /** The entry's complete page route table, including server-only pages. */
    routes: IPageRouter[];
    /** Optional URL prefix for this entry's routes, e.g. "/admin". */
    basePath?: string;
    /** Entry default render mode. */
    render?: IRenderMode;
    cacheControl?: string;
    meta?: IGetMetaFn | IMetaProps;
    /** Remote app: modules exposed by this entry (used by alcor). */
    exposes?: Record<string, string>;
    /** DOM container id for the automatic client mount; default "app". */
    mountId?: string;
    /** Client navigation mode; default "server". */
    navigation?: "server" | "client";
    /** Marker set by defineEntry; lets bootstrap distinguish entries from routes. */
    __mizarEntry?: true;
}

export interface IAppRouter {
    name: string;
    basePath: string;
    entry: string;
    cacheControl?: string;
    /** Resolved render mode (page-level override may still apply). */
    render: IRenderMode;
    /** Whether `_notssr` may override this app's pages to CSR. */
    allowRequestOverride?: boolean;
    pageRouter: IPageRouter[];
    /** Precompiled full URL patterns (basePath included, catch-all excluded). */
    fullPatterns?: string[];
    meta: IMetaProps;
}

/**
 * Server-only page routes that are NOT part of any client entry.
 *
 * They must be imported from the server entry (normally src/server/**), never
 * from src/isomorphic/**, so their components cannot enter the client bundle.
 * This is the security boundary for "the server may have pages the browser does
 * not have" (docs/框架设计宪法.md §3.2/§11).
 */
export interface IServerBootstrapOptions {
    serverRoutes?: IPageRouter[];
    /**
     * Allow `_notssr` to override a client-capable page to CSR.
     * Default false (v3 policy); WebServer({ notSSR: true }) enables it.
     */
    renderOverride?: boolean;
}

export interface IBootstrapOptions {
    appId?: string;
    /**
     * EXTERNAL reverse-proxy prefix only (e.g. "/myapp" when the proxy strips
     * it). It is composed with the app's basePath; never repeat basePath here.
     */
    basename?: string;
    /**
     * "server" (default): URL not handled by the current router becomes a full
     * document request. "client": keep it in the browser (pure-SPA opt-out).
     */
    navigation?: "server" | "client";
}

export interface IFetchConfig extends AxiosRequestConfig {
    showLoading?: boolean;
}

export interface IRouteContainerProps {
    pageRouter: IPageRouter[];
    dispatch?;
    children?: ReactNode;
    [key: string]: any;
}

export interface IMatchedRouteCom {
    element: ReactNode;
    pageComName?: string;
    params?: Params;
}

export interface IGetLogger {
    getLogger(category?: string): ILogger;
    [propName: string]: any;
}

export interface ILogger {
    info: (...args: any) => void;
    log: (...args: any) => void;
    warn: (...args: any) => void;
    error: (...args: any) => void;
    [propName: string]: any;
}
