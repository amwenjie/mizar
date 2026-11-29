import queryString from "query-string";
import React, { useEffect } from "react";
import { matchRoutes, useLocation, useNavigationType, useRoutes } from "react-router-dom";
import { loadingId } from "../../../config/index.js";
import type { IPageRouter, IRouteContainerProps } from "../../../interface.js";
import { useMizarStore } from "../../libs/moduleScope.js";
import { getInitialData, getMatchedComponent } from "../../libs/metaCollector.js";
import { findReducerEntries } from "../../libs/reducerRegistry.js";
import { getStoreController } from "../../libs/storeController.js";
import { applyPreloadedData, getDataSignature } from "../../libs/componentData.js";
import { resolvePageKey, resolvePageParams, shouldReusePageData } from "../../libs/pageScope.js";
import { canClientHandle } from "../../libs/apps.js";
import { getBoot } from "../../libs/boot.js";
import getMatchedBranch from "../../libs/getMatchedBranch.js";
import { getBrowserDataTransport } from "../../fetch.js";
import getLoading from "../Loading/index.js";

const FetchLoading = getLoading(loadingId);

declare const IS_SERVER_RUNTIME;

let isFirstNavigation = true;
let isFirstSSR = true;
if (!IS_SERVER_RUNTIME) {
    const boot = getBoot();
    isFirstSSR = !!(boot && boot.render.mode === "hydrate");
}

function Routes(props: {
    router: IPageRouter[];
    children?: React.ReactNode;
}) {
    // Hooks must run unconditionally, so useRoutes is always called and the
    // result is discarded when the URL must be handled by the server.
    const matched = useRoutes(props.router);
    if (!IS_SERVER_RUNTIME && !isFirstNavigation) {
        // The URL changed in the browser and the current app cannot render it
        // (no match, or only the app's catch-all matched). Decide nothing here:
        // the effect below turns it into a full document request so the server
        // owns cross-SPA routing and the final HTTP status.
        if (!canClientHandle(window.location.pathname, props.router)) {
            return null;
        }
    }
    return matched;
}

function ScrollToTop() {
    const { pathname } = useLocation();

    useEffect(() => {
        window.scrollTo(0, 0);
    }, [pathname]);

    return null;
}

function findPageReducer(element: any): string {
    if (!element) {
        return "";
    }
    const type = element.type;
    const meta = type && type.__mizarMeta;
    if (meta && meta.id) {
        return meta.id;
    }
    const entries = findReducerEntries(type);
    return entries.length > 0 ? entries[0].id : "";
}

function RouteContainer(props: IRouteContainerProps) {
    const { pathname, search } = useLocation();
    const navigationType = useNavigationType();
    const store = useMizarStore();
    const controller = getStoreController(store);
    const matches = matchRoutes(props.pageRouter, pathname);
    const pageKey = resolvePageKey(matches);
    const params = resolvePageParams(matches);
    const query = queryString.parse(search);
    const leaf: any = matches && matches.length > 0 ? matches[matches.length - 1] : null;
    const routeName = leaf && leaf.route && typeof leaf.route.name === "string" ? leaf.route.name : "";
    const derivedReducer = findPageReducer(leaf && leaf.route ? leaf.route.element : null);
    const pageKeyChanged = !controller || controller.pageKey !== pageKey;
    // Server and hydration keep the exact boot/page reducer. On client
    // navigation the previous page's reducer must not leak into the new page;
    // the route name is the synchronous fallback until getInitialData returns
    // the real reducer name (and marks it as a base slice).
    const pageReducer = IS_SERVER_RUNTIME || !pageKeyChanged
        ? ((controller && controller.pageReducer) || derivedReducer || routeName)
        : (derivedReducer || routeName || "");
    if (controller) {
        controller.setPageContext({
            key: pageKey,
            reducer: pageReducer,
            params,
            query,
        });
    }

    useEffect(() => {
        const pageDataSignature = `${pageKey}|${getDataSignature(params, query)}`;
        const cb = async () => {
            // The very first mount is never redirected: the server already
            // produced this document (including an in-app 404), and redirecting
            // here would loop.
            const firstNavigation = isFirstNavigation;
            isFirstNavigation = false;
            if (firstNavigation && IS_SERVER_RUNTIME) {
                return;
            }
            const fullPathname = window.location.pathname;
            if (!firstNavigation && !canClientHandle(fullPathname, props.pageRouter)) {
                window.location.assign(fullPathname + window.location.search + window.location.hash);
                return;
            }
            // Browser back/forward restores the previous view when the page
            // data signature is unchanged. PUSH/REPLACE (including clicking a
            // link to the same URL) are new user actions and must re-run the
            // page loader.
            if (controller && shouldReusePageData(
                navigationType,
                pageKey,
                pageDataSignature,
                controller.pageLoaded,
            )) {
                return;
            }
            const matchedBranch = getMatchedBranch(props.pageRouter, pathname);
            if (!matchedBranch) {
                window.location.reload();
                return;
            }
            const matchedPageCom = getMatchedComponent(matchedBranch);
            if (!matchedPageCom) {
                window.location.reload();
                return;
            }
            const pageQuery = queryString.parse(search);
            const { preloadData, pageReducerName } = await getInitialData(
                matchedPageCom,
                {
                    baseUrl: fullPathname,
                    params: matchedPageCom.params || {},
                    query: pageQuery,
                    body: {},
                },
                pageKey,
                getBrowserDataTransport(),
            );
            if (controller) {
                controller.markPage(pageReducerName);
                controller.setPageContext({
                    key: pageKey,
                    reducer: pageReducerName || pageReducer,
                    params,
                    query: queryString.parse(search),
                });
            }
            applyPreloadedData(store, pageKey, pageReducerName, preloadData);
            controller?.setPageLoaded(pageKey, pageDataSignature);
            if (preloadData[pageReducerName] && preloadData[pageReducerName].title) {
                document.title = preloadData[pageReducerName].title;
            }
        };
        if (isFirstSSR && isFirstNavigation) {
            // SSR hydration: the server already ran getInitialData. Mark this
            // signature as cached so a later browser back can restore the page
            // without overwriting its state, then skip the fetch.
            isFirstNavigation = false;
            isFirstSSR = false;
            controller?.setPageLoaded(pageKey, pageDataSignature);
            return;
        }
        cb();
    }, [pathname, search, navigationType]);

    return (<>
        <ScrollToTop />
        <Routes router={props.pageRouter} />
        <div className="loading-container"><FetchLoading /></div>
    </>);
}

export default RouteContainer;
