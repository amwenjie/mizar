import { loadableReady } from '@loadable/component'
import React, { Suspense } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { IBootstrapOptions, IPageRouter } from "../interface.js";
import { getStore } from "./getStore.js";
import { preloadLoadables, preloadRouteLoadables } from "./libs/loadablePreload.js";
import { preloadRemoteComponents } from "./libs/remoteRuntime.js";
import { ensureBootSlices } from "./libs/componentData.js";
import { MizarStoreProvider } from "./libs/moduleScope.js";
import { setNavigationContext } from "./libs/apps.js";
import { getBoot, getBootUsedRemotes } from "./libs/boot.js";
import { filterClientRoutes, joinUrl, normalizeBasePath } from "./libs/routePaths.js";
import RouteContainer from "./components/RouteContainer/index.js";
import appState from "./libs/state.js";

function isPathWithinBase(pathname: string, base: string): boolean {
    if (!base || base === "/") {
        return true;
    }
    return pathname === base || pathname.startsWith(`${base}/`);
}

function warnOnDoublePrefix(externalBase: string, spaBase: string): void {
    if (externalBase === "/" || spaBase === "/") {
        return;
    }
    if (externalBase === spaBase || externalBase.endsWith(spaBase)) {
        console.warn(
            "[mizar] bootstrap basename and Entry basePath look duplicated: "
            + `basename=${externalBase}, basePath=${spaBase}. `
            + "basename is only the external reverse-proxy prefix; basePath already covers the app prefix.",
        );
    }
}

export function bootstrap(pageRouter: IPageRouter[], options: IBootstrapOptions = {}) {
    return async (id = "app"): Promise<Root> => {
        const container = document.getElementById(id);
        if (!container) {
            throw new Error(`mizar bootstrap: container #${id} not found`);
        }
        const boot = getBoot();
        if (!boot) {
            throw new Error("mizar bootstrap: window.__MIZAR__ is missing");
        }
        if (boot.render.mode === "no-hydrate") {
            return undefined as any;
        }

        const externalBase = normalizeBasePath(options.basename || "/");
        const spaBase = normalizeBasePath((boot.app && boot.app.base) || "/");
        const routerBase = joinUrl(externalBase, spaBase);
        // A client Entry is only valid inside its own URL view. Chrome DevTools
        // and similar agents may load a SPA document at /.well-known/...; never
        // mount a basename router there (and never hydrate the wrong SPA).
        if (!isPathWithinBase(window.location.pathname, routerBase)) {
            container.setAttribute("data-mizar-not-mounted", "url-outside-base");
            return undefined as any;
        }
        await loadableReady();
        warnOnDoublePrefix(externalBase, spaBase);
        // Server-only pages are not part of the browser route table; a
        // navigation to one falls through to a full document request.
        const clientRouter = filterClientRoutes(pageRouter);
        setNavigationContext({
            router: clientRouter,
            externalBase,
            spaBase,
            mode: options.navigation === "client" ? "client" : "server",
        });
        await preloadRouteLoadables(clientRouter, routerBase === "/" ? undefined : routerBase);
        const unavailable = (boot.remotes && boot.remotes.unavailable) || {};
        const usedRemotes = getBootUsedRemotes().filter((moduleId) => {
            const slash = moduleId.indexOf("/");
            const name = slash > 0 ? moduleId.slice(0, slash) : moduleId;
            const entry = unavailable[name];
            return !(entry && (entry.retryAfterMs || 0) > 0);
        });
        await preloadRemoteComponents(usedRemotes);
        await preloadLoadables();

        const store = getStore();
        // Hydration must see the same remote slices the server created. Do this
        // before hydrateRoot: preloaded keys are replayed once their reducer is
        // mounted on the host store.
        ensureBootSlices(store, boot);
        const AppJSX = (
            <MizarStoreProvider store={store}>
                <BrowserRouter basename={routerBase === "/" ? undefined : routerBase}>
                    <Suspense fallback={null}>
                        <RouteContainer pageRouter={clientRouter} />
                    </Suspense>
                </BrowserRouter>
            </MizarStoreProvider>
        );
        let root;
        if (boot.render.mode === "hydrate") {
            root = hydrateRoot(container, AppJSX);
        } else {
            root = createRoot(container);
            root.render(AppJSX);
        }
        appState.isClientBootstraped = true;
        return root;
    };
}
