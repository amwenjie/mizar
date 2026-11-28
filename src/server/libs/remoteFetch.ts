import type { Request } from "express";
import { getRemoteConfig } from "./remoteRegistry.js";

/**
 * Build the in-process fetch handed to a remote's getInitialData on the server.
 * It is scoped to the remote's own apiBase and forwards only the cookie header
 * the host request carries.
 */
export function createRemoteFetch(req: Request | undefined, name: string) {
    const apiBase = getRemoteConfig(name)?.apiBase;
    if (!apiBase) {
        return null;
    }
    return async (options: any) => {
        if (typeof options?.url !== "string" || !options.url.startsWith("/")) {
            throw new Error("remote fetch only accepts a relative path");
        }
        const target = new URL(options.url, apiBase);
        if (!target.href.startsWith(apiBase)) {
            throw new Error("remote fetch escaped apiBase");
        }
        const headers: Record<string, string> = { ...(options.headers || {}) };
        if (req?.headers.cookie) {
            headers.cookie = req.headers.cookie;
        }
        const response = await fetch(target, {
            method: options.method || "GET",
            headers,
            body: options.body,
        });
        const data = await response.json().catch(() => null);
        return { data, status: response.status };
    };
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
