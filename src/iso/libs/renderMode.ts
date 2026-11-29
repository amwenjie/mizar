import type { IAppRouter, IPageRouter, IRenderMode } from "../../interface.js";

/**
 * Render-mode resolution (docs/框架设计宪法.md §6).
 *
 * Order:
 *   page.render ?? entry.render ?? "hydrate"
 *
 * `_notssr` is a request-level override to CSR. It is only honored for pages
 * that already have a client render path; a server-only page can never be
 * downgraded to CSR (that would bypass the server-only security boundary).
 */
export interface IRenderModeSource {
    render?: IRenderMode;
}

/** Entry/site render mode; no legacy ssr/client flags. */
export function renderModeFromFlags(source?: IRenderModeSource): IRenderMode {
    if (source && (source.render === "server" || source.render === "hydrate" || source.render === "csr")) {
        return source.render;
    }
    return "hydrate";
}

export function hasNotSSRFlag(query: unknown): boolean {
    return !!query && typeof query === "object" && "_notssr" in (query as Record<string, unknown>);
}

/**
 * Resolve the effective render mode for one request.
 *
 * Page-level `server` always wins over the request override. `_notssr` only
 * changes a client-capable page to `csr`; it never turns a `server` page into
 * a client page.
 */
export function resolveRenderMode(
    app: Pick<IAppRouter, "render" | "allowRequestOverride"> | undefined,
    route?: Pick<IPageRouter, "render"> | null,
    query?: unknown,
): IRenderMode {
    const base = renderModeFromFlags(app);
    const pageMode = route && (route.render === "server" || route.render === "hydrate" || route.render === "csr")
        ? route.render
        : undefined;
    let mode: IRenderMode = pageMode || base;
    // Request-level override is a policy capability, not a public protocol.
    // It is disabled by default; server-only pages can never be downgraded.
    if (mode !== "server" && app?.allowRequestOverride === true && hasNotSSRFlag(query)) {
        mode = "csr";
    }
    return mode;
}

/** Whether this request should render/hydrate a client entry. */
export function isClientRenderMode(mode: IRenderMode): boolean {
    return mode === "hydrate" || mode === "csr";
}
