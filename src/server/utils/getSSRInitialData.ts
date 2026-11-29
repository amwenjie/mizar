import type { Request } from "express";
import type { IDataTransport } from "../../iso/libs/dataTransport.js";
import { getInitialData } from "../../iso/libs/metaCollector.js";
import type { IInitialRenderData, IMatchedRouteCom } from "../../interface.js";

export default async function getSSRInitialData(
    matchedPageCom: IMatchedRouteCom,
    req: Request,
    pageKey = "",
    transport?: IDataTransport,
): Promise<IInitialRenderData> {
    const initialData = await getInitialData(matchedPageCom, req, pageKey, transport);
    let preloadData: unknown = {};
    let pageReducerName = "";
    if (initialData.preloadData) {
        preloadData = initialData.preloadData;
    }
    if (initialData.pageReducerName) {
        pageReducerName = initialData.pageReducerName;
    }
    return {
        preloadData,
        pageReducerName,
        pageComName: initialData.pageComName,
    };
}
