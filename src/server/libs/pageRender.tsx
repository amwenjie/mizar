import { ChunkExtractor } from "@loadable/server";
import type { Request, Response } from "express";
import fs from "fs-extra";
import path from "node:path";
import { PassThrough, Transform } from "node:stream";
import React, { Suspense } from "react";
import ReactDomServer from "react-dom/server";
import { Provider } from "react-redux";
import type { RouteMatch } from "react-router-dom";
import { StaticRouter } from "react-router-dom/server.js";
import { loadingId } from "../../config/index.js";
import { getReducerName as getLoadingReducerName } from "../../iso/components/Loading/index.js";
import RouteContainer from "../../iso/components/RouteContainer/index.js";
import type { IMizarBoot } from "../../iso/libs/boot.js";
import { createRemoteCollector } from "../../iso/libs/remoteContext.js";
import { getDataSignature } from "../../iso/libs/componentData.js";
import { GLOBAL_DATA_SIGNATURE } from "../../iso/libs/globalState.js";
import { getMatchedComponent } from "../../iso/libs/metaCollector.js";
import { createPageStore } from "../../iso/libs/pageStore.js";
import type { IMizarStoreController } from "../../iso/libs/storeController.js";
import { fetchWithRequestObject } from "../../iso/fetch.js";
import type { IAppRouter, IInitialRenderData, IMetaProps } from "../../interface.js";
import getLogger from "../utils/logger.js";
import checkNotSSR from "../utils/checkNotSSR.js";
import getSSRInitialData from "../utils/getSSRInitialData.js";
import getRequestUrl from "../utils/getRequestUrl.js";
import state from "./state.js";
import {
    getPublicRemote,
    getRemoteCssLinks,
    REMOTE_ASSETS_ENDPOINT,
    rewriteRemoteAssetUrls,
} from "./remotesConfig.js";
import { getRemoteConfig, getRemoteStatus } from "./remoteRegistry.js";
import { createRemoteFetch } from "./remoteFetch.js";
import { runWithExtractor } from "./extractorContext.js";

const logger = getLogger().getLogger("server/libs/pageRender");

const clientStatsFile = path.resolve("./loadable-stats.json");
if (!fs.existsSync(clientStatsFile)) {
    throw new Error("application couldn't deploy without ./loadable-stats.json");
}

let cachedStats: any = null;
function getLoadableStats(): any {
    if (!cachedStats) {
        cachedStats = fs.readJSONSync(clientStatsFile);
    }
    return cachedStats;
}

export const createScriptElement =
    (url: string|JSX.Element, index?: number) =>
        typeof url === "string"
            ? (typeof index === "number"
                ? <script defer key={"sct" + index} src={url}></script>
                : <script defer src={url}></script>)
            : url;

export const createStyleElement =
    (url: string|JSX.Element, index?: number) =>
        typeof url === "string"
            ? (typeof index === "number"
                ? <link href={url} key={"stl" + index} type="text/css" rel="stylesheet" />
                : <link href={url} type="text/css" rel="stylesheet" />)
            : url;

export function getHtmlMeta(extractor: ChunkExtractor, baseMeta: IMetaProps = state.meta): IMetaProps {
    const sourceMeta = baseMeta || {};
    const meta: IMetaProps = {
        ...sourceMeta,
        styles: [...(sourceMeta.styles || [])],
        scripts: [...(sourceMeta.scripts || [])],
        links: [...(sourceMeta.links || [])],
        metas: [...(sourceMeta.metas || [])],
    };
    let styleIndex = meta.styles.length;
    let scriptIndex = meta.scripts.length;
    let linkIndex = meta.links.length;
    meta.styles = meta.styles
        .map(createStyleElement)
        .concat(extractor.getStyleElements(() => {
            return {
                key: "stl" + styleIndex++
            };
        }));
    meta.scripts = meta.scripts
        .map(createScriptElement)
        .concat(
            extractor.getScriptElements(() => {
                return {
                    defer: true,
                    async: false,
                    key: "sct" + scriptIndex++
                };
            })
        );
    meta.links = meta.links.concat(extractor.getLinkElements(
        () => {
            return {
                key: "lnk" + linkIndex++
            };
        }
    ));

    logger.debug("meta: ", meta);
    return meta;
}

function getMetaData(pageInitialState: IMetaProps) {
    const meta: IMetaProps = {};
    if (pageInitialState.title) {
        meta.title = pageInitialState.title;
    }
    if (pageInitialState.description) {
        meta.description = pageInitialState.description;
    }
    if (pageInitialState.keywords) {
        meta.keywords = pageInitialState.keywords;
    }
    return meta;
}

export function getErrorPageRenderString() {
    return '<html><head><meta charset="utf-8" /><meta http-equiv="Content-Type" content="text/html; charset=utf-8" /><meta http-equiv="x-ua-compatible" content="ie=edge" /><meta name="viewport" content="width=device-width,initial-scale=1,minimum-scale=1.0,maximum-scale=1,user-scalable=no" /></head><body>服务出错，稍后重试</body></html>';
}

function escapeJSON(value: string): string {
    return value
        .replace(/</g, "\\u003c")
        .replace(/>/g, "\\u003e")
        .replace(/&/g, "\\u0026")
        .replace(/\u2028/g, "\\u2028")
        .replace(/\u2029/g, "\\u2029");
}

/**
 * One bootstrap object instead of a pile of window globals.
 *
 * Remote assets are inlined only for the remotes this page actually rendered
 * during SSR; everything else is resolved on demand through the framework
 * endpoint when a client-side navigation needs it.
 */
function mergeUnavailable(
    extra: Record<string, { reason?: string; retryAfterMs?: number }> = {},
): Record<string, { reason?: string; retryAfterMs?: number }> {
    const result = { ...extra };
    const now = Date.now();
    for (const item of getRemoteStatus()) {
        if (item.status === "ready" || result[item.name]) {
            continue;
        }
        result[item.name] = {
            reason: item.error,
            retryAfterMs: Math.max(0, (item.nextRetryAt || 0) - now),
        };
    }
    return result;
}

function getBootstrapData(
    initialState: any,
    app: IAppRouter | undefined,
    mode: IMizarBoot["render"]["mode"],
    remoteCss: IMizarBoot["render"]["remoteCss"],
    usedRemotes: string[],
    route: string,
    unavailable: Record<string, { reason?: string; retryAfterMs?: number }> = {},
    page: { key: string; reducer: string } = { key: "", reducer: "" },
    loadedData: Record<string, string> = {},
): IMizarBoot {
    const serverOnly = !!app && app.client === false;
    const assets: IMizarBoot["remotes"]["assets"] = {};
    const orderedUsed = serverOnly ? [] : [...usedRemotes].sort();
    if (!serverOnly) {
        const names = new Set<string>();
        for (const moduleId of orderedUsed) {
            const slash = moduleId.indexOf("/");
            if (slash > 0) {
                names.add(moduleId.slice(0, slash));
            }
        }
        for (const name of names) {
            const remote = getPublicRemote(name);
            if (remote) {
                assets[name] = remote;
            }
        }
    }
    return {
        version: 1,
        app: {
            name: app ? app.name : "",
            base: app ? app.basePath : "/",
        },
        route,
        page,
        render: { mode, remoteCss, loadedData },
        state: initialState || {},
        remotes: {
            endpoint: serverOnly ? "" : REMOTE_ASSETS_ENDPOINT,
            used: orderedUsed,
            assets,
            unavailable: serverOnly ? undefined : unavailable,
        },
    };
}

const afsFnCache = new Map<string, string>();

function getAutoFontSizeFn(calcRootFontSize) {
    if (typeof calcRootFontSize !== "number" && typeof calcRootFontSize !== "function") {
        return "";
    }
    const cacheKey = typeof calcRootFontSize === "number"
        ? `number:${calcRootFontSize}`
        : `function:${calcRootFontSize.toString()}`;
    if (afsFnCache.has(cacheKey)) {
        return afsFnCache.get(cacheKey);
    }
    let afsFn = "";
    if (typeof calcRootFontSize === "number") {
        afsFn = ['(function () {',
            'var debc;',
            'function setRootFontSize() {',
            'var rootElement = document.documentElement;',
            'var styleElement = document.createElement("style");',
            'var dpr = Number(window.devicePixelRatio.toFixed(5)) || 1;',
            'var rootFontSize = rootElement.clientWidth / ',
            calcRootFontSize / 100,
            ';rootElement.setAttribute("data-dpr", dpr.toString());',
            'rootElement.style.fontSize = rootFontSize + "px";',
            '}setRootFontSize();',
            'window.addEventListener("resize", function () { clearTimeout(debc); debc = setTimeout(setRootFontSize, 500); });',
            '}());'
        ].join('');
    } else {
        afsFn = "(" + calcRootFontSize.toString() + "());";
    }
    afsFnCache.set(cacheKey, afsFn);
    return afsFn;
}

function getHeadJSX(props: { meta?: IMetaProps; resLocals?: any }) {
    const { meta = {} as IMetaProps, resLocals = {} } = props;
    const {
        title,
        keywords,
        description,
        favicon,
        styles = [],
        links = [],
        metas = [],
        calcRootFontSize,
    } = meta as any;
    const rfs = getAutoFontSizeFn(calcRootFontSize);

    return (<head>
        <meta charSet="utf-8" />
        <meta httpEquiv="content-type" content="text/html; charset=utf-8" />
        <title>{title}</title>
        <meta httpEquiv="x-ua-compatible" content="ie=edge" />
        {keywords && <meta name="keywords" content={keywords} />}
        {description && <meta name="description" content={description} />}
        <meta name="viewport" content="width=device-width,initial-scale=1,minimum-scale=1.0,maximum-scale=1,user-scalable=no" />
        {metas}
        {favicon && [
            <link key="l1" href={favicon} rel="icon" />,
            <link key="l2" href={favicon} rel="shortcut icon" />,
            <link key="l3" href={favicon} rel="bookmark" />]}
        {links}
        {styles}
        {rfs && <script
            nonce={resLocals.fsResponsiveNonce}
            dangerouslySetInnerHTML={{__html: rfs}}
        ></script>}
    </head>);
}

function getStoreScriptJSX(boot: IMizarBoot, resLocals: any = {}) {
    const json = escapeJSON(JSON.stringify(boot));
    return <script
        nonce={resLocals.csDataNonce}
        dangerouslySetInnerHTML={{__html: `;window.__MIZAR__=${json};`}}
    ></script>;
}

function getHtmlJSX(props) {
    const {
        boot,
        appHtml = "",
        resLocals = {},
        meta = {},
    } = props;
    const { scripts = [] } = meta;

    return (<html>
        {getHeadJSX({ meta, resLocals })}
        <body>
            <div id="app" dangerouslySetInnerHTML={{ __html: appHtml }}></div>
            {getStoreScriptJSX(boot, resLocals)}
            {scripts}
        </body>
    </html>);
}

function createExtractor(app: IAppRouter, serverOnly: boolean): ChunkExtractor {
    return new ChunkExtractor({
        stats: getLoadableStats(),
        entrypoints: serverOnly ? [] : [app.entry],
    });
}

function renderAppTree(
    extractor: ChunkExtractor,
    app: IAppRouter,
    store: any,
    req: Request,
) {
    return extractor.collectChunks(
        <Provider store={store}>
            <StaticRouter
                location={getRequestUrl(req)}
                basename={app.basePath === "/" ? undefined : app.basePath}
            >
                <Suspense fallback={null}>
                    <RouteContainer pageRouter={app.pageRouter} />
                </Suspense>
            </StaticRouter>
        </Provider>
    );
}

function withTimeout<T>(promise: Promise<T>, timeout: number, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeout}ms`)), timeout);
        timer.unref?.();
        promise.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error) => {
                clearTimeout(timer);
                reject(error);
            },
        );
    });
}

/**
 * Request-scoped component data reader for SSR.
 *
 * Connected local components and remote components both go through this reader.
 * A pending getInitialData throws its promise, so React Suspense retries the
 * subtree after the data lands in the component's page-scoped store slice.
 * The reader lives on the store controller, so a nested remote copy uses the
 * host request's reader instead of its own module state.
 */
function createComponentDataReader(
    req: Request,
    store: any,
    controller: IMizarStoreController,
    preloadData: Record<string, any>,
) {
    const cache = new Map<string, {
        status: "pending" | "ready" | "error";
        promise?: Promise<any>;
        data?: any;
        error?: any;
    }>();

    const read = (options: {
        component: any;
        sliceKey: string;
        reducer?: any;
        owner?: string;
        global?: boolean;
        params?: any;
        query?: any;
        body?: any;
    }) => {
        const {
            component,
            sliceKey,
            reducer,
            owner,
        } = options;
        if (!component || !sliceKey || typeof component.getInitialData !== "function") {
            if (reducer && !controller.hasSlice(sliceKey)) {
                controller.ensureSlice(sliceKey, reducer, { pageKey: controller.pageKey });
            }
            return undefined;
        }
        const params = options.params || {};
        const query = options.query || req.query || {};
        const body = options.body || req.body || {};
        const global = !!options.global;
        const signature = global ? GLOBAL_DATA_SIGNATURE : getDataSignature(params, query);
        const cacheKey = `${sliceKey}|${signature}`;

        if (controller.getLoaded(sliceKey) === signature) {
            const state = controller.getState();
            return state ? state[sliceKey] : preloadData[sliceKey];
        }
        if (Object.prototype.hasOwnProperty.call(preloadData, sliceKey)) {
            controller.setLoaded(sliceKey, signature);
            return preloadData[sliceKey];
        }

        let entry = cache.get(cacheKey);
        if (!entry) {
            controller.streamSuspended = true;
            const remoteConfig = owner ? getRemoteConfig(owner) : undefined;
            const initFetch = owner
                ? createRemoteFetch(req, owner)
                : fetchWithRequestObject(req);
            let task = Promise.resolve().then(() => component.getInitialData(initFetch, {
                params,
                query,
                body,
            }));
            if (owner && remoteConfig && remoteConfig.dataTimeout) {
                task = withTimeout(task, remoteConfig.dataTimeout, `remote ${owner} getInitialData`);
            }
            entry = { status: "pending" };
            entry.promise = task.then((data) => {
                if (owner && remoteConfig && remoteConfig.maxDataSize) {
                    let serialized: string;
                    try {
                        serialized = JSON.stringify(data);
                    } catch (e) {
                        throw new Error(`remote ${owner} data is not JSON serializable: ${e.message}`);
                    }
                    if (serialized.length > remoteConfig.maxDataSize) {
                        throw new Error(`remote ${owner} data exceeds ${remoteConfig.maxDataSize} bytes`);
                    }
                }
                if (reducer && !controller.hasSlice(sliceKey)) {
                    controller.ensureSlice(sliceKey, reducer, {
                        global,
                        pageKey: global ? "" : controller.pageKey,
                    });
                }
                controller.applyData(sliceKey, data);
                const current = controller.getState();
                const state = current ? current[sliceKey] : data;
                preloadData[sliceKey] = state;
                controller.setLoaded(sliceKey, signature);
                entry!.status = "ready";
                entry!.data = state;
                return state;
            }).catch((error) => {
                entry!.status = "error";
                entry!.error = error;
                // Do not retry in a render loop; the boundary/local component
                // shows its fallback/initial state.
                controller.setLoaded(sliceKey, signature);
                return {
                    error: true,
                    message: String(error && error.message || error),
                };
            });
            cache.set(cacheKey, entry);
        }

        if (entry.status === "pending") {
            throw entry.promise;
        }
        if (entry.status === "error") {
            return {
                error: true,
                message: String(entry.error && entry.error.message || entry.error),
            };
        }
        return entry.data;
    };

    return { read };
}

/**
 * Buffered pipeable render for non-streaming responses of pages that use
 * remotes: it waits for all Suspense boundaries (data fetching) before sending,
 * so the response is still a complete HTML document.
 */
function renderToBufferedString(jsx: React.ReactElement): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        const pass = new PassThrough();
        pass.on("data", (chunk: Buffer) => chunks.push(chunk));
        pass.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        pass.on("error", reject);
        const stream = ReactDomServer.renderToPipeableStream(jsx, {
            onAllReady() {
                stream.pipe(pass);
            },
            onShellError(error) {
                reject(error);
            },
            onError(error) {
                logger.error("SSR render error (buffered)", error);
            },
        });
    });
}

function appendRemoteStyles(meta: IMetaProps, app: IAppRouter, hrefs: string[]): IMetaProps {
    if (app.client === false || hrefs.length === 0) {
        return meta;
    }
    const existing = meta.styles || [];
    return {
        ...meta,
        styles: [
            ...existing,
            // These links sit next to loadable styles inside <head>. They need
            // keys just like any other array child, otherwise React warns:
            // "Check the top-level render call using <head>."
            ...hrefs.map((href, index) => createStyleElement(href, existing.length + index)),
        ],
    };
}

const ASSET_TOKEN_PREFIX = "__MIZAR_ASSET_BASE_";

/**
 * Streaming HTML is written chunk by chunk. A remote asset placeholder can be
 * split across chunk boundaries, so the tail is carried until the token closes.
 */
function createAssetRewriteStream(): Transform {
    let carry = "";
    const rewriteChunk = (text: string, final: boolean): string => {
        let combined = carry + text;
        carry = "";
        if (!final) {
            const index = combined.lastIndexOf(ASSET_TOKEN_PREFIX);
            if (index >= 0) {
                const tail = combined.slice(index);
                if (!tail.includes("__", ASSET_TOKEN_PREFIX.length)) {
                    carry = tail;
                    combined = combined.slice(0, index);
                }
            }
        }
        return rewriteRemoteAssetUrls(combined);
    };
    return new Transform({
        transform(chunk, _encoding, callback) {
            try {
                callback(null, rewriteChunk(chunk.toString("utf8"), false));
            } catch (e) {
                callback(e as Error);
            }
        },
        flush(callback) {
            callback(null, rewriteChunk("", true));
        },
    });
}

export async function getResponsePage(
    req: Request,
    res: Response,
    app: IAppRouter,
    matchedRoute: RouteMatch,
    pageKey = "",
): Promise<string> {
    const serverOnly = app.client === false;
    const notSSR = serverOnly ? false : (!app.ssr || checkNotSSR(req.query || {}));
    let appHtml = "";
    let preloadData: any = {};
    let pageReducerName = "";
    const matchedPageCom = getMatchedComponent(matchedRoute);
    const extractor = createExtractor(app, serverOnly);
    const collector = createRemoteCollector();
    let controller: IMizarStoreController | null = null;

    if (notSSR) {
        logger.info("app 为 CSR 或请求携带 _notssr 标志，跳过服务端首屏数据获取.");
    } else {
        if (!matchedPageCom) {
            throw new Error("matched page component is empty");
        }
        const initialData: IInitialRenderData = await getSSRInitialData(matchedPageCom, req, pageKey);
        preloadData = initialData.preloadData;
        pageReducerName = initialData.pageReducerName;
        preloadData[getLoadingReducerName(loadingId)] = app.meta.loading;

        const created = createPageStore({
            appId: app.name,
            pageKey,
            pageReducer: pageReducerName,
            params: matchedPageCom.params || {},
            query: (req.query || {}) as Record<string, any>,
            preloadedState: preloadData,
            devTools: false,
        });
        const store = created.store;
        controller = created.controller;
        const reader = createComponentDataReader(req, store, controller, preloadData);
        controller.setRemoteRuntime({
            readData: reader.read,
            remoteCollector: collector,
            inlineCss: false,
            getRemoteCss: (moduleId: string) => getRemoteCssLinks([moduleId]),
            markRemoteUnavailable: (name: string, reason?: string) => {
                if (name && !controller!.unavailable[name]) {
                    controller!.unavailable[name] = { reason, retryAfterMs: 5000 };
                }
            },
        });

        const jsx = renderAppTree(extractor, app, store, req);
        // Always render through the pipeable stream and buffer until all
        // Suspense boundaries are ready. This covers component-data suspension
        // and nested loadable components regardless of whether the app has remotes.
        appHtml = await runWithExtractor(extractor, () => renderToBufferedString(jsx));
    }

    let meta = getHtmlMeta(extractor, app.meta);
    if (serverOnly) {
        meta.scripts = [...(app.meta.scripts || [])];
        meta.links = [...(app.meta.links || [])];
    }
    if (!notSSR) {
        meta = {
            ...meta,
            ...getMetaData(preloadData[pageReducerName] || {}),
        };
    }
    const usedRemotes = collector.list();
    const mode: IMizarBoot["render"]["mode"] = serverOnly ? "no-hydrate" : (notSSR ? "csr" : "hydrate");
    const remoteCss: IMizarBoot["render"]["remoteCss"] = notSSR || serverOnly ? "none" : "head";
    if (!notSSR && !serverOnly) {
        meta = appendRemoteStyles(meta, app, getRemoteCssLinks(usedRemotes));
    }
    const boot = getBootstrapData(
        preloadData,
        app,
        mode,
        remoteCss,
        usedRemotes,
        getRequestUrl(req),
        mergeUnavailable(controller ? controller.getUnavailable() : {}),
        { key: pageKey, reducer: pageReducerName },
        controller ? { ...controller.loadedData } : {},
    );

    const html = "<!DOCTYPE html>" + ReactDomServer.renderToStaticMarkup(getHtmlJSX({
        boot,
        appHtml,
        meta,
        resLocals: res.locals || {},
    }));
    return rewriteRemoteAssetUrls(html);
}

/**
 * P4 streaming: head is flushed before the tree renders, so remote CSS is
 * emitted next to the component instead of in <head> (only used remotes).
 */
export async function streamResponsePage(
    req: Request,
    res: Response,
    app: IAppRouter,
    matchedRoute: RouteMatch,
    pageKey = "",
): Promise<void> {
    const serverOnly = app.client === false;
    const notSSR = serverOnly ? false : (!app.ssr || checkNotSSR(req.query || {}));
    const matchedPageCom = getMatchedComponent(matchedRoute);
    if (notSSR || !matchedPageCom) {
        const html = await getResponsePage(req, res, app, matchedRoute, pageKey);
        res.end(html);
        return;
    }

    const extractor = createExtractor(app, serverOnly);
    const collector = createRemoteCollector();
    const initialData: IInitialRenderData = await getSSRInitialData(matchedPageCom, req, pageKey);
    const preloadData = initialData.preloadData;
    const pageReducerName = initialData.pageReducerName;
    preloadData[getLoadingReducerName(loadingId)] = app.meta.loading;

    const created = createPageStore({
        appId: app.name,
        pageKey,
        pageReducer: pageReducerName,
        params: matchedPageCom.params || {},
        query: (req.query || {}) as Record<string, any>,
        preloadedState: preloadData,
        devTools: false,
    });
    const store = created.store;
    const controller = created.controller;
    const reader = createComponentDataReader(req, store, controller, preloadData);
    controller.setRemoteRuntime({
        readData: reader.read,
        remoteCollector: collector,
        inlineCss: true,
        getRemoteCss: (moduleId: string) => getRemoteCssLinks([moduleId]),
        markRemoteUnavailable: (name: string, reason?: string) => {
            if (name && !controller.unavailable[name]) {
                controller.unavailable[name] = { reason, retryAfterMs: 5000 };
            }
        },
    });

    const jsx = renderAppTree(extractor, app, store, req);

    const buildMeta = (): IMetaProps => {
        let meta = getHtmlMeta(extractor, app.meta);
        if (serverOnly) {
            meta = {
                ...meta,
                scripts: [...(app.meta.scripts || [])],
                links: [...(app.meta.links || [])],
            };
        }
        return {
            ...meta,
            ...getMetaData(preloadData[pageReducerName] || {}),
        };
    };

    const requestedTimeout = Number((req.query || {}).__streamTimeout);
    const streamTimeout = Number.isFinite(requestedTimeout) && requestedTimeout > 0
        ? requestedTimeout
        : 10000;

    let shellMeta: IMetaProps | null = null;
    let tailWritten = false;
    let finished = false;
    let timer: NodeJS.Timeout | undefined;
    let stream: ReturnType<typeof ReactDomServer.renderToPipeableStream> | undefined;

    await runWithExtractor(extractor, () => new Promise<void>((resolve) => {
        const finish = () => {
            if (finished) return;
            finished = true;
            if (timer) clearTimeout(timer);
            resolve();
        };

        const writeTail = () => {
            if (tailWritten) return;
            tailWritten = true;
            if (res.writableEnded) {
                finish();
                return;
            }
            try {
                const finalMeta: any = buildMeta();
                const emittedStyles = (shellMeta && (shellMeta.styles || []).length) || 0;
                const emittedLinks = (shellMeta && (shellMeta.links || []).length) || 0;
                const lateStyles = (finalMeta.styles || []).slice(emittedStyles);
                const lateLinks = (finalMeta.links || []).slice(emittedLinks);
                const scripts = finalMeta.scripts || [];
                const usedRemotes = collector.list();
                const boot = getBootstrapData(
                    preloadData,
                    app,
                    "hydrate",
                    "inline",
                    usedRemotes,
                    getRequestUrl(req),
                    mergeUnavailable(controller.getUnavailable()),
                    { key: pageKey, reducer: pageReducerName },
                    { ...controller.loadedData },
                );
                res.write("</div>");
                res.write(rewriteRemoteAssetUrls(ReactDomServer.renderToStaticMarkup(<>
                    {getStoreScriptJSX(boot, res.locals || {})}
                    {lateStyles}
                    {lateLinks}
                    {scripts}
                </>)));
                res.end("</body></html>");
            } catch (e) {
                logger.error("streaming tail error", e);
                if (!res.writableEnded) res.end("</body></html>");
            }
            finish();
        };

        timer = setTimeout(() => {
            logger.error("streaming SSR timeout after", streamTimeout, "ms");
            try {
                stream?.abort();
            } catch (e) {
                logger.warn("streaming abort failed", e);
            }
            writeTail();
        }, streamTimeout);
        timer.unref?.();

        res.on("close", () => {
            if (finished) return;
            logger.warn("streaming client closed early");
            try {
                stream?.abort();
            } catch (e) {
                logger.warn("streaming abort failed", e);
            }
            finish();
        });

        stream = ReactDomServer.renderToPipeableStream(jsx, {
            onShellReady() {
                void (async () => {
                    // Give React one macrotask to surface component-data
                    // suspensions. onShellReady can race with the last suspended
                    // boundary; deciding too early would stream a boundary whose
                    // browser hydration is synchronous (React #418).
                    await new Promise<void>((resolve) => {
                        const timer = setTimeout(resolve, 50);
                        timer.unref?.();
                    });
                    if (finished || res.writableEnded) {
                        finish();
                        return;
                    }
                    if (controller.streamSuspended) {
                        // A component-data boundary suspended. React streaming
                        // emits a hidden segment + fallback, but the browser has
                        // the data synchronously in boot state and would hydrate
                        // the boundary without suspending. Fall back to the
                        // buffered document for these requests; pages without
                        // component-data suspension still stream normally.
                        try {
                            stream?.abort();
                        } catch (e) {
                            logger.warn("streaming fallback abort failed", e);
                        }
                        try {
                            const html = await getResponsePage(req, res, app, matchedRoute, pageKey);
                            if (!res.writableEnded) {
                                // A single end still uses chunked encoding (no
                                // Content-Length), without splitting markup at an
                                // arbitrary UTF-16 boundary.
                                res.end(html);
                            }
                        } catch (e) {
                            logger.error("streaming fallback render failed", e);
                            if (!res.writableEnded) {
                                res.end(getErrorPageRenderString());
                            }
                        }
                        finish();
                        return;
                    }
                    try {
                        shellMeta = buildMeta();
                        const headMarkup = ReactDomServer.renderToStaticMarkup(
                            getHeadJSX({ meta: shellMeta, resLocals: res.locals || {} }),
                        );
                        res.setHeader("X-No-Compress", "1");
                        res.write("<!DOCTYPE html><html>");
                        res.write(rewriteRemoteAssetUrls(headMarkup));
                        res.write('<body><div id="app">');
                        (res as any).flushHeaders?.();
                        (res as any).flush?.();

                        const pass = new PassThrough();
                        const rewrite = createAssetRewriteStream();
                        pass.pipe(rewrite).pipe(res, { end: false });
                        pass.on("data", (chunk: Buffer) => {
                            (res as any).flush?.();
                        });
                        rewrite.on("end", () => writeTail());
                        pass.on("error", (error) => {
                            logger.error("streaming pass error", error);
                            writeTail();
                        });
                        rewrite.on("error", (error) => {
                            logger.error("streaming asset rewrite error", error);
                            writeTail();
                        });
                        stream.pipe(pass);
                    } catch (e) {
                        logger.error("streaming shell error", e);
                        if (res.headersSent) {
                            writeTail();
                        } else {
                            if (!res.writableEnded) res.end(getErrorPageRenderString());
                            finish();
                        }
                    }
                })();
            },
            onShellError(error) {
                logger.error("streaming shell render error", error);
                if (!res.headersSent) {
                    if (!res.writableEnded) res.end(getErrorPageRenderString());
                    finish();
                    return;
                }
                writeTail();
            },
            onError(error) {
                logger.error("streaming render error", error);
            },
        });
    }));
}
