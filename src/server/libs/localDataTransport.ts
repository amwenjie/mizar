import axios from "axios";
import type { Request } from "express";
import httpMock, { type RequestMethod } from "node-mocks-http";
import type {
    IDataTransport,
    IDataTransportRequest,
    IDataTransportResponse,
} from "../../iso/libs/dataTransport.js";
import apiController from "./apiController.js";
import httpResCodeMap from "../utils/httpResCodeMap.js";

function normalize(input: IDataTransportRequest | string): IDataTransportRequest {
    return typeof input === "string" ? { url: input } : { ...input };
}

/**
 * Server-local transport: a relative /api request is dispatched in-process
 * through the same API router the browser uses, carrying the current request's
 * cookies and headers. It never opens a network connection and never exposes
 * the server's API implementation to the browser bundle.
 */
export function createServerLocalDataTransport(req?: Request): IDataTransport {
    return {
        origin: req ? `${req.protocol || "http"}://${req.get?.("host") || "localhost"}` : "",
        async request(input): Promise<IDataTransportResponse> {
            const config = normalize(input);
            if (!config.url) {
                throw new Error("mizar data transport: request.url is required");
            }
            if (/^https?:\/\//i.test(config.url)) {
                const response = await axios({
                    ...config,
                    url: config.url,
                });
                return {
                    data: response.data,
                    status: response.status,
                    headers: response.headers,
                    statusText: response.statusText,
                };
            }
            if (!/^\/api\//.test(config.url)) {
                throw new Error(`服务端 fetch 只支持 /api/ 相对路径或 http(s) 绝对地址：${config.url}`);
            }
            if (!req) {
                throw new Error("服务端相对 /api 请求需要当前请求上下文");
            }
            const url = config.url.replace(/^\/api/, "");
            const method = (config.method || "GET").toUpperCase();
            const mockRequest = httpMock.createRequest({
                method: method as RequestMethod,
                url,
                query: config.params || {},
                body: config.data || {},
                cookies: (req as any).cookies,
                headers: req.headers,
            });
            return await new Promise<IDataTransportResponse>((resolve, reject) => {
                void (async () => {
                    const events = await import("node:events");
                    const mockResponse = httpMock.createResponse({
                        eventEmitter: events.default,
                    });
                    mockResponse.on("end", () => {
                        const status = mockResponse._getStatusCode();
                        const data = mockResponse._isJSON()
                            ? mockResponse._getJSONData()
                            : mockResponse._getData();
                        const response: IDataTransportResponse = {
                            data,
                            status,
                            headers: mockResponse._getHeaders(),
                            statusText: httpResCodeMap[status],
                        };
                        if (status !== 200) {
                            reject(response);
                        } else {
                            resolve(response);
                        }
                    });
                    try {
                        await apiController(mockRequest, mockResponse);
                    } catch (e) {
                        reject(e);
                    }
                })().catch(reject);
            });
        },
    };
}
