import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Per-request ChunkExtractor. The server-side loadable shim needs to register
 * the client chunk of a component that is discovered during render (including
 * loadables nested inside a page), without a global mutable extractor that would
 * mix concurrent requests.
 */
const storage = new AsyncLocalStorage<any>();

export function runWithExtractor<T>(extractor: any, fn: () => T): T {
    return storage.run(extractor, fn);
}

export function getCurrentExtractor(): any {
    return storage.getStore();
}
