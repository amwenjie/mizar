import { createRequire } from "node:module";
import vm from "node:vm";
import * as ReactModule from "react";
import * as ReactDomModule from "react-dom";
import * as ReactDomClientModule from "react-dom/client";
import * as ReactDomServerModule from "react-dom/server";
import * as ReactJsxRuntime from "react/jsx-runtime";
import * as ReactJsxDevRuntime from "react/jsx-dev-runtime";
import * as ReduxModule from "redux";
import * as ReactRouterModule from "react-router";
import * as ReactRouterDomModule from "react-router-dom";
import { getMizarStoreContext, getModuleScopeContext } from "../../iso/libs/moduleScope.js";

/**
 * Host module instances available to a remote server bundle.
 *
 * The remote always receives these exact host namespaces; it never loads a
 * second copy of a base dependency.
 */
export const HOST_MODULES: Record<string, any> = {
    "react": ReactModule,
    "react-dom": ReactDomModule,
    "react-dom/client": ReactDomClientModule,
    "react-dom/server": ReactDomServerModule,
    "react/jsx-runtime": ReactJsxRuntime,
    "react/jsx-dev-runtime": ReactJsxDevRuntime,
    "redux": ReduxModule,
    "react-router": ReactRouterModule,
    "react-router-dom": ReactRouterDomModule,
};

const hostRequire = createRequire(import.meta.url);

function packageName(moduleId: string): string {
    const parts = moduleId.split("/");
    return moduleId.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

function hostVersion(moduleId: string): string {
    try {
        return hostRequire(`${packageName(moduleId)}/package.json`).version || "*";
    } catch {
        return "*";
    }
}

/**
 * The capability share scope handed to a standard MF server container.
 * Only HOST_MODULES are exposed; the remote still cannot require arbitrary
 * host packages.
 */
export function createHostShareScope(): Record<string, any> {
    const scope: Record<string, any> = {};
    for (const [id, moduleValue] of Object.entries(HOST_MODULES)) {
        const version = hostVersion(id);
        scope[id] = {
            [version]: {
                get: () => Promise.resolve(() => moduleValue),
                loaded: true,
                eager: true,
            },
        };
    }
    return scope;
}

export interface IRemoteSandboxOptions {
    name: string;
    code: string;
    timeout: number;
    /** Optional allowlist of host module ids; defaults to HOST_MODULES keys. */
    allowedModules?: string[];
    /** Origins the remote server code may reach via direct fetch(). */
    allowedOrigins?: string[];
}

export interface IRemoteSandboxResult {
    exported: any;
    require: (id: string) => any;
}

function createRestrictedRequire(name: string, allowedModules?: string[]) {
    const allowed = Array.isArray(allowedModules) && allowedModules.length > 0
        ? new Set(allowedModules)
        : null;
    return (id: string) => {
        if (allowed && !allowed.has(id)) {
            throw new Error(`remote ${name} server entry cannot require "${id}"`);
        }
        const hostModule = HOST_MODULES[id];
        if (!hostModule) {
            throw new Error(`remote ${name} server entry cannot require "${id}"`);
        }
        return hostModule;
    };
}

function createSafeProcess() {
    return {
        env: {
            // Never expose the host process env (secrets, deployment paths).
            NODE_ENV: process.env.NODE_ENV || "production",
        },
        browser: false,
        platform: process.platform,
        arch: process.arch,
        version: process.version,
        cwd: () => "/",
        nextTick: (callback: (...args: any[]) => void, ...args: any[]) => {
            queueMicrotask(() => callback(...args));
        },
        on: () => undefined,
        once: () => undefined,
    };
}

function createRestrictedFetch(allowedOrigins: string[]) {
    const origins = new Set(allowedOrigins.filter(Boolean));
    return async (input: any, init?: any) => {
        const raw = typeof input === "string"
            ? input
            : (input && typeof input.url === "string" ? input.url : "");
        let origin = "";
        try {
            origin = new URL(raw, [...origins][0] || "http://localhost").origin;
        } catch {
            origin = "";
        }
        if (!origin || !origins.has(origin)) {
            throw new Error(`remote server code cannot fetch outside its declared origins: ${raw}`);
        }
        if (typeof (globalThis as any).fetch !== "function") {
            throw new Error("remote server code requires a Node fetch implementation");
        }
        return (globalThis as any).fetch(input, init);
    };
}

/**
 * Execute a remote server container in a capability-limited VM context.
 *
 * - no host process/env/fs/child_process;
 * - require() only exposes explicit host modules;
 * - direct fetch() is limited to the remote's declared origins;
 * - per-execution timeout;
 * - global/globalThis point at the sandbox, not the host.
 */
export function executeRemoteServerModule(options: IRemoteSandboxOptions): IRemoteSandboxResult {
    const require = createRestrictedRequire(options.name, options.allowedModules);
    const sandbox: any = {
        module: { exports: {} as any },
        exports: {},
        require,
        console,
        process: createSafeProcess(),
        Buffer,
        URL,
        URLSearchParams,
        TextEncoder: (globalThis as any).TextEncoder,
        TextDecoder: (globalThis as any).TextDecoder,
        AbortController: (globalThis as any).AbortController,
        AbortSignal: (globalThis as any).AbortSignal,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        setImmediate,
        clearImmediate,
        queueMicrotask,
        fetch: createRestrictedFetch(options.allowedOrigins || []),
        __filename: `${options.name}-server-container.js`,
        __dirname: "",
    };
    sandbox.exports = sandbox.module.exports;
    sandbox.global = sandbox;
    sandbox.globalThis = sandbox;
    // Share the host's React context objects with the remote mizar copy. A VM
    // has its own global, so Symbol.for alone is not enough.
    sandbox[Symbol.for("@mizar/module-scope-context")] = getModuleScopeContext();
    sandbox[Symbol.for("@mizar/store-context")] = getMizarStoreContext();
    const context = vm.createContext(sandbox);
    vm.runInContext(options.code, context, {
        timeout: options.timeout,
        filename: `${options.name}-server-container.js`,
    });
    return {
        exported: sandbox.module.exports,
        require,
    };
}
