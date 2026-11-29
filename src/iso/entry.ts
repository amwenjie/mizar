import type { IEntryDescriptor } from "../interface.js";

/**
 * Entry descriptor helper (docs/框架设计宪法.md §3.2).
 *
 * The contract is the default-exported descriptor shape; `defineEntry` is a
 * typed helper and a client auto-mount marker, not a magic function name.
 * Only one canonical helper is provided: no aliases, so there is never a
 * "which entry helper" choice.
 *
 *   // src/isomorphic/spa1.ts
 *   export default defineEntry({ routes, basePath: "/admin" });
 *
 * Server: import the same module and pass it to bootstrap(server)([...]).
 * Browser: the descriptor mounts itself after the document boot payload has
 * been written; no explicit bootstrap(...)() call is required.
 */
export function defineEntry(descriptor: IEntryDescriptor): IEntryDescriptor {
    const entry: IEntryDescriptor = {
        ...descriptor,
        __mizarEntry: true,
    };

    if (typeof window !== "undefined" && (window as any).__MIZAR__) {
        // Defer until the current entry module has finished evaluating. The
        // dynamic import keeps bootstrap (and react-dom/client) out of the
        // server-side evaluation path when the server imports this same file
        // to read its routes.
        const mount = () => {
            Promise.resolve().then(async () => {
                try {
                    const { bootstrap } = await import("./bootstrap.js");
                    await bootstrap(entry.routes, {
                        navigation: entry.navigation,
                    })(entry.mountId || "app");
                } catch (error) {
                    console.error("[mizar] entry auto-mount failed", error);
                }
            });
        };
        if (typeof document !== "undefined" && document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", mount, { once: true });
        } else {
            mount();
        }
    }

    return entry;
}

export default defineEntry;
