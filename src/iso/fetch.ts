import axios from "axios";
import httpMock, { type RequestMethod } from "node-mocks-http";
import { IFetchConfig } from "../interface.js";
import { loadingId } from "../config/index.js";
import apiController from "../server/libs/apiController.js";
import httpResCodeMap from "../server/utils/httpResCodeMap.js";
import { getStore } from "./getStore.js";
import { resolveRemoteUrl } from "./libs/remoteRequest.js";
import { hideLoading as hideFetchLoading, showLoading as showFetchLoading } from "./components/Loading/actions.js";

declare const IS_SERVER_RUNTIME;
let loadingNumber = 0;

export const fetchWithRequestObject = (httpRequest) => async (config: IFetchConfig) => {
    if (!config || !config.url) {
        throw new Error("fetch() parameters error");
    }

    if (IS_SERVER_RUNTIME) {
        // 是nodejs环境
        let data;
        let url = config.url;
        if (url.startsWith("http://") || url.startsWith("https://")) {
            // 从服务端请求API团队提供的API服务
            // 这种情况下的请求，cookie是无法工作的，获取的IP会替换成客户端的IP
            const response = await axios(config);
            data = response.data;
        } else {
            if (/^\/api\//.test(url)) {
                url = url.replace(/^\/api/, "");
            } else {
                // 服务端相对 URL 只允许 /api/；静默返回 undefined 会让页面在下游
                // 拿不到数据却无任何提示，改为明确报错。
                throw new Error(`服务端 fetch 只支持 /api/ 相对路径或 http(s) 绝对地址：${config.url}`);
            }
            if (!httpRequest) {
                throw new Error("请使用getInitialData中传入的fetch方法，否则nodejs无法获取到当前页面的url参数和cookie");
            }
            // 请求本地API
            const method = (config.method || "GET").toUpperCase();
            const mockRequest = httpMock.createRequest({
                method: method as RequestMethod,
                url,
                query: config.params || {},
                body: config.data || {},
                cookies: httpRequest && httpRequest.cookies,
                headers: httpRequest && httpRequest.headers,
            });

            data = await new Promise((resolve, reject) => {
                (async () => {
                    const events = await import("node:events");
                    const mockResponse = httpMock.createResponse({
                        eventEmitter: events.default,
                    });
                    mockResponse.on("end", () => {
                        let data;
                        if (mockResponse._isJSON()) {
                            data = mockResponse._getJSONData();
                        } else {
                            data = mockResponse._getData();
                        }
                        const status = mockResponse._getStatusCode();
                        const res = {
                            data,
                            status,
                            headers: mockResponse._getHeaders(),
                            statusText: httpResCodeMap[status],
                        };

                        if (status !== 200) {
                            reject(res);
                        } else {
                            resolve(res);
                        }
                    });
                    try {
                        await apiController(mockRequest, mockResponse);
                    } catch (e) {
                        reject(e);
                    }
                })().catch(reject);
            });
        }
        return data;
    } else {
        // 客户端浏览器环境

        if (config.showLoading) {
            // 显示loading
            showLoading();
        }
        const finalOptions = {
            withCredentials: true,
            ...config,
            // In a remote MF build, a relative API URL belongs to the remote's
            // own origin, not the host page. Outside a remote it is unchanged.
            url: resolveRemoteUrl(config.url),
        };
        delete finalOptions.showLoading;
        if (config.showLoading) {
            return new Promise((resolve, reject) => {
                axios(finalOptions)
                    .then(response => {
                        hideLoading();
                        resolve(response);
                    })
                    .catch(reason => {
                        hideLoading();
                        reject(reason);
                    });
            });
        } else {
            return axios(finalOptions);
        }
    }
};

function showLoading() {
    loadingNumber++;
    getStore().dispatch(showFetchLoading(loadingId));
}

function hideLoading() {
    if (loadingNumber > 0) { 
        loadingNumber--;
        if (loadingNumber <= 0) {
            getStore().dispatch(hideFetchLoading(loadingId));
        }
    }
}

const fetch = fetchWithRequestObject(null);

export function getRawAxios() {
    return axios;
}

export default fetch;
