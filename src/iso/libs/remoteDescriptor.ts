/**
 * The uniform remote contract (docs/框架设计宪法.md §9).
 *
 * The browser container and the server container are two loaders for the same
 * descriptor; the module runtime (defineStateful/hooks, scope, DataTransport) is
 * identical to a local module. The descriptor is also the single place where
 * trust capabilities are declared.
 */
export interface IRemoteExposeDescriptor {
    moduleId: string;
    client?: {
        entry?: string;
        js?: string[];
        css?: string[];
    };
    server?: {
        entry?: string;
        integrity?: string;
    };
}

export interface IRemoteCapabilities {
    /** Host module ids the remote server code may require; empty = framework allowlist. */
    modules?: string[];
    /** Origins the remote may reach via direct network calls. */
    network?: string[];
    /** Cookie forwarding policy for remote server data calls. */
    cookies?: "none" | "origin";
}

export interface IRemoteContract {
    version: string;
    peer?: Record<string, string>;
}

export interface IRemoteDescriptor {
    name: string;
    /** Browser-visible origin used to resolve the remote's assets/API. */
    origin: string;
    exposes: Record<string, IRemoteExposeDescriptor>;
    capabilities: IRemoteCapabilities;
    contract: IRemoteContract;
}
