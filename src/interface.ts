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

export type IPageRouter = RouteObject & {
    caseSensitive?: boolean;
    children?: IPageRouter[];
    path?: string;
    name?: string;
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
export interface IAppDefinition {
    name: string;
    /** Optional URL prefix for this app's routes, e.g. "/admin". Default "/". */
    basePath?: string;
    entry?: string;
    ssr?: boolean;
    /** false = server-only app: render SSR HTML without client entry/hydration. */
    client?: boolean;
    /** true = do not expose this app in the public window.__APPS__ list. */
    hidden?: boolean;
    /** Cache-Control for server-only apps. Default "private, no-store". */
    cacheControl?: string;
    router: IPageRouter[];
    meta?: IGetMetaFn | IMetaProps;
}

export interface IAppRouter {
    name: string;
    basePath: string;
    entry: string;
    ssr: boolean;
    client: boolean;
    hidden: boolean;
    cacheControl?: string;
    pageRouter: IPageRouter[];
    /** Precompiled full URL patterns (basePath included, catch-all excluded). */
    fullPatterns?: string[];
    meta: IMetaProps;
    streaming?: boolean;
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
