import React from "react";
import { getCurrentExtractor } from "./extractorContext.js";

/**
 * Server-side replacement for @loadable/component.
 *
 * @loadable's server mode uses requireSync(), which only works when every
 * loadable module is in the initial server chunk. With per-page server chunks a
 * nested loadable (e.g. SlowWidget inside StreamSlow) is not there yet, so this
 * shim suspends on requireAsync() and registers its CLIENT chunk name with the
 * current ChunkExtractor. React's Suspense (buffered or streaming) resolves it.
 */
/** Server alias for @loadable/component's browser hydration helper. */
export function loadableReady(callback?: () => void): Promise<void> {
    if (typeof callback === "function") {
        callback();
    }
    return Promise.resolve();
}

export default function loadable(options: any) {
    if (!options || typeof options !== "object") {
        throw new Error("mizar server loadable: expected @loadable/component options");
    }
    const resolved = new Map<string, any>();

    const getKey = (props: any) => {
        try {
            return options.resolve ? options.resolve(props) : "default";
        } catch {
            return "default";
        }
    };

    const registerChunk = (props: any) => {
        try {
            const extractor = getCurrentExtractor();
            const chunkName = typeof options.chunkName === "function"
                ? options.chunkName(props)
                : undefined;
            if (extractor && chunkName) {
                extractor.addChunk(chunkName);
            }
        } catch (e) {
            // chunk extraction is best-effort; never break SSR for it
        }
    };

    const Component = (props: any) => {
        const key = getKey(props);
        registerChunk(props);
        let module = resolved.get(key);
        if (!module) {
            if (typeof options.requireAsync !== "function") {
                throw new Error("mizar server loadable: requireAsync is missing");
            }
            const promise = options.requireAsync(props).then((loaded: any) => {
                resolved.set(key, loaded);
                return loaded;
            });
            throw promise;
        }
        const Real = module.default || module;
        return React.createElement(Real, props);
    };

    Component.load = () => options.requireAsync
        ? options.requireAsync({})
        : Promise.resolve();
    Component.preload = Component.load;
    return Component;
}
