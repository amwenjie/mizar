import axios from "axios";
import { resolveRemoteUrl } from "./remoteRequest.js";

/**
 * Data access capability injected into getInitialData / component data
 * (docs/框架设计宪法.md §8).
 *
 * Isomorphic code must depend on this interface, not on the server's in-process
 * API controller and not on a browser-only HTTP client. The server and browser
 * each provide an implementation at their boundary.
 */
export interface IDataTransportRequest {
    url: string;
    method?: string;
    params?: Record<string, any>;
    data?: any;
    headers?: any;
    withCredentials?: boolean;
    [key: string]: any;
}

export interface IDataTransportResponse {
    data: any;
    status: number;
    headers?: any;
    statusText?: string;
}

export interface IDataTransport {
    /** Base origin of this transport (diagnostics / URL resolution). */
    origin?: string;
    request(config: IDataTransportRequest | string): Promise<IDataTransportResponse>;
}

/**
 * Browser transport: HTTP with credentials. A remote-owned transport may pass
 * apiBase so relative URLs resolve to the remote's own API origin.
 */
export function createBrowserDataTransport(options: {
    apiBase?: string;
    withCredentials?: boolean;
} = {}): IDataTransport {
    const apiBase = options.apiBase ? options.apiBase.replace(/\/+$/, "") : "";
    return {
        origin: apiBase || (typeof window !== "undefined" ? window.location.origin : ""),
        async request(input) {
            const config: IDataTransportRequest = typeof input === "string"
                ? { url: input }
                : { ...input };
            if (!config.url) {
                throw new Error("mizar data transport: request.url is required");
            }
            let url = resolveRemoteUrl(config.url);
            if (apiBase && url.startsWith("/") && !url.startsWith("//")) {
                url = `${apiBase}${url}`;
            }
            const response = await axios({
                ...config,
                url,
                withCredentials: config.withCredentials !== undefined
                    ? config.withCredentials
                    : (options.withCredentials ?? true),
            });
            return response as IDataTransportResponse;
        },
    };
}
