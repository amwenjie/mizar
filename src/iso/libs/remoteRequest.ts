/**
 * Remote URL resolver.
 *
 * A remote component is written as if it runs inside its own app:
 *
 *   fetch("/api/count")
 *
 * alcor's remote Babel plugin rewrites only the URL argument:
 *
 *   fetch(__mizarResolveUrl("/api/count"))
 *
 * The actual fetch/axios functions are not replaced, so user interceptors and
 * monkey patches keep working. The host runtime registers the remote origin
 * under the build-time remote name before the container is initialized; in the
 * remote's own app no origin is registered and relative URLs are unchanged.
 */
declare const __MIZAR_REMOTE_NAME__: string;

const ORIGINS_KEY = "__MIZAR_REMOTE_ORIGINS__";

function getOrigins(): Record<string, string> {
    const globalStore = globalThis as any;
    if (!globalStore[ORIGINS_KEY]) {
        globalStore[ORIGINS_KEY] = {};
    }
    return globalStore[ORIGINS_KEY];
}

export function registerRemoteOrigin(name: string, origin: string): void {
    if (!name || !origin) {
        return;
    }
    getOrigins()[name] = origin.replace(/\/+$/, "");
}

/** Resolve a relative URL against the current remote's browser origin. */
export function resolveRemoteUrl(input: string): string {
    if (typeof input !== "string" || !input.startsWith("/") || input.startsWith("//")) {
        return input;
    }
    const name = typeof __MIZAR_REMOTE_NAME__ === "string" ? __MIZAR_REMOTE_NAME__ : "";
    const origin = name ? getOrigins()[name] : undefined;
    return origin ? `${origin}${input}` : input;
}
