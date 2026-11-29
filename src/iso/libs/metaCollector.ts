import React from "react";
import type { Params, RouteMatch } from "react-router-dom";
import type { IInitialRenderData, IMatchedRouteCom, IPageRouter } from "../../interface.js";
import type { IDataTransport } from "./dataTransport.js";
import getLogger from "../utils/logger.js";
import {
    findReducerEntries,
    type IReducerEntry,
} from "./reducerRegistry.js";

export {
    assertNoReducerConflicts,
    registerReducerConflict,
    registerRedux,
} from "./reducerRegistry.js";

const logger = getLogger().getLogger("iso/libs/metaCollector");

export function getMatchedComponent(matchedRoute: RouteMatch): {
    element: React.ReactNode;
    pageComName?: string;
    params?: Params;
} | null {
    if (matchedRoute.route.element) {
        return {
            params: matchedRoute.params,
            element: matchedRoute.route.element as React.ReactNode,
            pageComName: (matchedRoute.route as IPageRouter).name,
        };
    }
    return null;
}

/**
 * Page data collection.
 *
 * Page's own reducer keeps its base name. Sub-components are collected under
 * `<pageKey>.<componentId>` so the same component used by two pages produces
 * two independent store slices. Remote components are NOT part of this path:
 * RemoteBoundary owns their transport and mounts their scoped slice.
 */
export async function getInitialData(
    matchedPageCom: IMatchedRouteCom,
    request: any,
    pageKey = "",
    transport?: IDataTransport,
): Promise<IInitialRenderData> {
    if (!matchedPageCom || !matchedPageCom.element) {
        return {
            preloadData: {},
            pageComName: "",
            pageReducerName: "",
        };
    }
    const component: any = matchedPageCom.element;
    // A loadable page must be resolved before lookup: its module evaluation is
    // what calls defineStateful() and registers the reducer. Use the resolved module
    // as the identity target so the page no longer depends on route.name
    // matching its reducer id.
    let targetComponent: any = component;
    if (component && component.type) {
        const loadFn = typeof component.type.load === "function"
            ? component.type.load
            : (typeof component.type.preload === "function" ? component.type.preload : null);
        if (loadFn) {
            try {
                const loaded = await loadFn.call(component.type);
                const resolved = loaded && (loaded.default || loaded);
                if (resolved) {
                    targetComponent = resolved;
                }
            } catch (e) {
                logger.warn("loadable page preload failed: ", e);
            }
        }
    }
    const { preloadData, pageReducerName } = await collectPreloadData(
        targetComponent,
        request,
        {
            body: request.body || {},
            query: request.query || {},
            params: matchedPageCom.params ? { ...matchedPageCom.params } : {},
        },
        matchedPageCom.pageComName,
        pageKey,
        true,
        transport,
    );
    return {
        preloadData,
        pageReducerName,
        pageComName: matchedPageCom.pageComName || "",
    };
}

async function getSinglePreloadData(
    entry: IReducerEntry,
    request,
    options,
    transport?: IDataTransport,
): Promise<any> {
    let initialData = {};
    if (entry.component && typeof entry.component.getInitialData === "function") {
        if (!transport) {
            throw new Error(
                "[mizar] getInitialData requires a DataTransport; "
                + "pass it from the server/client boundary.",
            );
        }
        try {
            initialData = await entry.component.getInitialData(
                transport.request.bind(transport),
                options,
            );
        } catch (e) {
            logger.warn("业务方未捕获初始数据获取失败的异常 ", e);
        }
    } else if (entry.component) {
        logger.info("component dont have getInitialData method.");
    }
    let initialState = entry.reducer(undefined, { type: "@@mizar/INIT" });
    initialState = initialState && typeof initialState === "object" ? initialState : {};
    return {
        ...initialState,
        ...(initialData && typeof initialData === "object" ? initialData : {}),
    };
}

async function collectPreloadData(
    targetComponent: any,
    request: any,
    options: { body: any; query: any; params: any },
    targetName?: string,
    pageKey = "",
    isPageEntry = false,
    transport?: IDataTransport,
): Promise<{ preloadData: Record<string, any>; pageReducerName: string }> {
    const preloadData: Record<string, any> = {};
    const matchedEntries = findReducerEntries(targetComponent, targetName);
    if (matchedEntries.length === 0) {
        return { preloadData, pageReducerName: "" };
    }
    const primary = isPageEntry
        ? (matchedEntries.find((entry) => entry.id === targetName) || matchedEntries[0])
        : matchedEntries[0];
    const pageReducerName = isPageEntry ? primary.id : "";

    for (const entry of matchedEntries) {
        const key = isPageEntry && entry === primary
            ? entry.id
            : (pageKey ? `${pageKey}.${entry.id}` : entry.id);
        preloadData[key] = await getSinglePreloadData(entry, request, options, transport);
        if (entry.subComponents) {
            for (const subComponent of entry.subComponents) {
                const nested = await collectPreloadData(
                    subComponent,
                    request,
                    options,
                    undefined,
                    pageKey,
                    false,
                    transport,
                );
                Object.assign(preloadData, nested.preloadData);
            }
        }
    }

    return { preloadData, pageReducerName };
}
