import request from "../fetch.js";
import { getBootRemoteAssets } from "./boot.js";
import { getRemoteInfo } from "./remoteRuntime.js";
import { getDataSignature } from "./componentData.js";
import { GLOBAL_DATA_SIGNATURE } from "./globalState.js";
import { getStoreController, type IMizarStoreController } from "./storeController.js";

/**
 * Browser-side implementation of controller.fetchData.
 *
 * Imported only by the HOST client store creation, never by a remote component
 * bundle, so a remote copy does not pull axios / boot remote tables just to
 * call connect().
 */
export function createRemoteInitFetch(remoteName: string) {
    // Client-side navigation may resolve a remote through the assets endpoint,
    // in which case the boot table has no entry for it.
    const info = getRemoteInfo(remoteName) || getBootRemoteAssets()[remoteName];
    const apiBase = info && info.apiBase;
    return (inputConfig: any) => {
        const config = typeof inputConfig === "string" ? { url: inputConfig } : { ...inputConfig };
        if (apiBase && typeof config.url === "string"
            && config.url.startsWith("/") && !config.url.startsWith("//")) {
            config.url = `${apiBase.replace(/\/+$/, "")}${config.url}`;
        }
        // Cross-origin remote API calls should not force credentialed CORS
        // unless the component explicitly asks for it.
        if (config.withCredentials === undefined) {
            config.withCredentials = false;
        }
        return request(config);
    };
}

function withTimeout<T>(promise: Promise<T>, timeout: number, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeout}ms`)), timeout);
        promise.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error) => {
                clearTimeout(timer);
                reject(error);
            },
        );
    });
}

const pending = new Map<string, Promise<any>>();

export function installClientDataFetcher(controller: IMizarStoreController): void {
    if (!controller || controller.fetchData) {
        return;
    }
    controller.fetchData = (options) => {
        const {
            component,
            sliceKey,
            reducer,
            owner,
            params,
            query,
            body,
            timeout,
            global,
        } = options;
        const signature = global ? GLOBAL_DATA_SIGNATURE : getDataSignature(params, query);
        if (!sliceKey || !component) {
            return Promise.resolve(undefined);
        }
        if (controller.getLoaded(sliceKey) === signature) {
            const state = controller.getState();
            return Promise.resolve(state ? state[sliceKey] : undefined);
        }
        if (reducer && !controller.hasSlice(sliceKey)) {
            controller.ensureSlice(sliceKey, reducer, {
                global: !!global,
                pageKey: global ? "" : controller.pageKey,
            });
        }
        if (typeof component.getInitialData !== "function") {
            controller.setLoaded(sliceKey, signature);
            return Promise.resolve(undefined);
        }

        const pendingKey = `${sliceKey}|${signature}`;
        const existing = pending.get(pendingKey);
        if (existing) {
            return existing;
        }

        const initFetch = owner ? createRemoteInitFetch(owner) : request;
        let task = Promise.resolve().then(() => component.getInitialData(initFetch, {
            params: params || {},
            query: query || {},
            body: body || {},
        }));
        if (owner && timeout) {
            task = withTimeout(task, timeout, `[mizar] remote ${owner} getInitialData`);
        }
        const promise = task.then((data) => {
            controller.applyData(sliceKey, data);
            controller.setLoaded(sliceKey, signature);
            pending.delete(pendingKey);
            return data;
        }).catch((error) => {
            // Mark loaded so a render loop cannot hammer the endpoint. The
            // boundary/local component shows its fallback/initial state.
            controller.setLoaded(sliceKey, signature);
            pending.delete(pendingKey);
            throw error;
        });
        pending.set(pendingKey, promise);
        return promise;
    };
}

export function getClientDataFetcher(store: any) {
    const controller = getStoreController(store);
    return controller && controller.fetchData;
}
