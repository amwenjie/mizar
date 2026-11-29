import { getBoot, getBootLoadedData, getBootPage, takeBootState } from "./libs/boot.js";
import { createPageStore } from "./libs/pageStore.js";
import { installClientDataFetcher } from "./libs/componentDataClient.js";

declare const IS_SERVER_RUNTIME;
declare const IS_DEBUG_MODE;

let store;

/** Client singleton store. Server stores are per request (pageRender). */
export function getExistingStore() {
    return store;
}

export function getStore() {
    if (store) {
        return store;
    }
    if (IS_SERVER_RUNTIME) {
        return undefined;
    }
    const boot = getBoot();
    if (!boot) {
        return undefined;
    }
    const page = getBootPage();
    const { store: clientStore, controller } = createPageStore({
        appId: boot.app && boot.app.name ? boot.app.name : "",
        pageKey: page.key,
        pageReducer: page.reducer,
        preloadedState: takeBootState(),
        loadedData: getBootLoadedData(),
        singleton: true,
        devTools: typeof IS_DEBUG_MODE !== "undefined" && IS_DEBUG_MODE
            ? true
            : process.env.NODE_ENV !== "production",
    });
    store = clientStore;
    // The host owns the real fetch implementation; remote mizar copies only
    // call controller.fetchData, so they never bundle axios/page data code.
    installClientDataFetcher(controller);
    return store;
}
