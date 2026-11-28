/**
 * Runtime registry of remote components.
 *
 * Module Federation needs a STATIC `import()` for every remote module, so the
 * framework cannot build `import("remote/module")` from a runtime string. alcor
 * generates a small module (one inline `loadable(() => import("remote/module"))`
 * per configured expose), prepends it to every client/server entry, and registers
 * the resulting loadable here. `RemoteBoundary` then only needs the module id.
 *
 * The registry lives on globalThis so the server bundle (where the generated
 * module runs first) and the page components share it.
 */
export type RemoteComponentLike = any;

const GLOBAL_KEY = "__MIZAR_REMOTE_COMPONENTS__";
const globalStore = globalThis as any;

function getStore(): Record<string, RemoteComponentLike> {
    if (!globalStore[GLOBAL_KEY]) {
        globalStore[GLOBAL_KEY] = {};
    }
    return globalStore[GLOBAL_KEY];
}

export function registerRemoteComponent(moduleId: string, component: RemoteComponentLike): void {
    if (!moduleId || !component) {
        return;
    }
    getStore()[moduleId] = component;
}

export function getRemoteComponent(moduleId: string): RemoteComponentLike | undefined {
    return getStore()[moduleId];
}

export function listRemoteComponents(): string[] {
    return Object.keys(getStore());
}
