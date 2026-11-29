import type { Request } from "express";
import type {
    IDataTransport,
    IDataTransportRequest,
    IDataTransportResponse,
} from "../../iso/libs/dataTransport.js";
import { getRemoteConfig } from "./remoteRegistry.js";

/**
 * Build the transport handed to a remote component's getInitialData on the
 * server. It is scoped to the remote's own apiBase and forwards only the
 * headers the host allows (cookie today); it never falls back to the host's
 * API origin.
 */
export function createRemoteDataTransport(
    req: Request | undefined,
    name: string,
): IDataTransport | null {
    const apiBase = getRemoteConfig(name)?.apiBase;
    if (!apiBase) {
        return null;
    }
    const base = apiBase.replace(/\/+$/, "");
    return {
        origin: base,
        async request(input): Promise<IDataTransportResponse> {
            const config: IDataTransportRequest = typeof input === "string"
                ? { url: input }
                : { ...input };
            if (typeof config.url !== "string" || !config.url.startsWith("/")) {
                throw new Error("remote data transport only accepts a relative path");
            }
            const target = new URL(config.url, base);
            if (!target.href.startsWith(base)) {
                throw new Error("remote data transport escaped apiBase");
            }
            const headers: Record<string, any> = { ...(config.headers || {}) };
            if (req?.headers.cookie) {
                headers.cookie = req.headers.cookie;
            }
            const response = await fetch(target, {
                method: config.method || "GET",
                headers,
                body: config.data ?? config.body,
            });
            const data = await response.json().catch(() => null);
            return { data, status: response.status };
        },
    };
}

/** Backward-compatible callable form. Prefer createRemoteDataTransport. */
export function createRemoteFetch(req: Request | undefined, name: string) {
    const transport = createRemoteDataTransport(req, name);
    return transport ? transport.request.bind(transport) : null;
}

export function parseJSONParam(value: unknown): any {
    if (typeof value !== "string" || !value) {
        return undefined;
    }
    try {
        return JSON.parse(value);
    } catch {
        return undefined;
    }
}
