import axios from "axios";
import { IFetchConfig } from "../interface.js";
import { loadingId } from "../config/index.js";
import { getStore } from "./getStore.js";
import {
    createBrowserDataTransport,
    type IDataTransport,
} from "./libs/dataTransport.js";
import { hideLoading as hideFetchLoading, showLoading as showFetchLoading } from "./components/Loading/actions.js";

declare const IS_SERVER_RUNTIME;
let loadingNumber = 0;
let browserTransport: IDataTransport | undefined;

/**
 * The browser implementation of the data capability. Isomorphic code should
 * normally use the `initFetch`/transport passed into getInitialData instead of
 * importing this directly.
 */
export function getBrowserDataTransport(): IDataTransport {
    if (!browserTransport) {
        browserTransport = createBrowserDataTransport();
    }
    return browserTransport;
}

async function fetch(config: IFetchConfig) {
    if (IS_SERVER_RUNTIME) {
        throw new Error(
            "服务端不能直接使用 mizar/iso/fetch；请使用页面/组件 getInitialData 的 initFetch（DataTransport）/ctx。",
        );
    }
    if (!config || !config.url) {
        throw new Error("fetch() parameters error");
    }
    const { showLoading, ...requestConfig } = config;
    if (showLoading) {
        showLoadingIndicator();
    }
    try {
        return await getBrowserDataTransport().request({ ...requestConfig, url: config.url });
    } finally {
        if (showLoading) {
            hideLoadingIndicator();
        }
    }
}

function showLoadingIndicator() {
    loadingNumber++;
    const store = getStore();
    if (store) {
        store.dispatch(showFetchLoading(loadingId));
    }
}

function hideLoadingIndicator() {
    if (loadingNumber > 0) {
        loadingNumber--;
        if (loadingNumber <= 0) {
            const store = getStore();
            if (store) {
                store.dispatch(hideFetchLoading(loadingId));
            }
        }
    }
}

export function getRawAxios() {
    return axios;
}

export default fetch;
