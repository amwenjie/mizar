import React, { Suspense, useEffect, useState } from "react";
import { useStore } from "react-redux";
import { getBoot, getBootRemoteAssets } from "../../libs/boot.js";
import { getRemoteComponent } from "../../libs/remoteLoaders.js";
import {
    getRemoteFailure,
    getRemoteInfo,
    loadRemoteExpose,
    markRemoteFailure,
} from "../../libs/remoteRuntime.js";
import { createGenericReducer, useRemoteComponentData } from "../../libs/componentData.js";
import { globalSliceKey } from "../../libs/globalState.js";
import { sanitizeKeyPart } from "../../libs/pageScope.js";
import { getStoreController } from "../../libs/storeController.js";

declare const IS_SERVER_RUNTIME;

export type RemoteFallback = React.ReactNode | (() => React.ReactNode);

export interface IRemoteBoundaryProps {
    /**
     * Remote module id, e.g. "micro_1/counting". No build-time importer exists:
     * the browser loads the container from the bootstrap payload (or fetches its
     * asset info on demand), the server resolves it from the RemoteRegistry.
     */
    module: string;
    /**
     * Rendered when the remote is offline, fails to load, or throws while
     * rendering. Accepts a DOM node or a function component returning DOM.
     */
    fallback?: RemoteFallback;
    /** Optional remote name for diagnostics; defaults to the module prefix. */
    name?: string;
    /** Any other props are forwarded to the remote component. */
    [key: string]: any;
}

function renderFallback(fallback: RemoteFallback | undefined): React.ReactNode {
    if (typeof fallback === "function") {
        const Fn = fallback as () => React.ReactNode;
        return <Fn />;
    }
    return fallback ?? null;
}

class RemoteErrorBoundary extends React.Component<
    { fallback?: RemoteFallback; children?: React.ReactNode; onError?: (error: any) => void },
    { failed: boolean }
> {
    state = { failed: false };

    static getDerivedStateFromError() {
        return { failed: true };
    }

    componentDidCatch(error: any) {
        this.props.onError?.(error);
    }

    render() {
        if (this.state.failed) {
            return renderFallback(this.props.fallback);
        }
        return this.props.children;
    }
}

type RemoteLoadState =
    | { status: "idle"; component: null }
    | { status: "loading"; component: null }
    | { status: "ready"; component: any }
    | { status: "error"; component: null; error: any };

function splitModuleId(moduleId: string): { remoteName: string; exposeName: string } {
    const slash = moduleId.indexOf("/");
    return slash > 0
        ? { remoteName: moduleId.slice(0, slash), exposeName: moduleId.slice(slash + 1) }
        : { remoteName: moduleId, exposeName: "" };
}

/**
 * Resolve a remote component on the client, lazily. On the server this returns
 * the already-registered component synchronously.
 */
function useRemoteComponent(moduleId: string, unavailableReason?: string): RemoteLoadState {
    const { remoteName } = splitModuleId(moduleId);
    const [state, setState] = useState<RemoteLoadState>(() => {
        const component = getRemoteComponent(moduleId);
        if (component) {
            return { status: "ready", component };
        }
        if (unavailableReason) {
            return { status: "error", component: null, error: new Error(unavailableReason) };
        }
        return { status: "idle", component: null };
    });

    useEffect(() => {
        if (state.status === "ready" || state.status === "error") {
            return;
        }
        const knownFailure = getRemoteFailure(remoteName);
        if (knownFailure) {
            setState({ status: "error", component: null, error: knownFailure.error });
            return;
        }
        let alive = true;
        setState({ status: "loading", component: null });
        loadRemoteExpose(moduleId)
            .then((loaded) => {
                if (alive) {
                    setState({ status: "ready", component: loaded });
                }
            })
            .catch((error) => {
                markRemoteFailure(remoteName, error);
                if (alive) {
                    setState({ status: "error", component: null, error });
                }
            });
        return () => {
            alive = false;
        };
    }, [moduleId, remoteName, state.status]);

    return state;
}

function getClientRemoteCss(moduleId: string): string[] {
    const { remoteName, exposeName } = splitModuleId(moduleId);
    const info = getRemoteInfo(remoteName) || getBootRemoteAssets()[remoteName];
    const expose = info && info.exposes ? info.exposes[exposeName] : undefined;
    return expose && Array.isArray(expose.css) ? expose.css : [];
}

interface IRemoteContentProps extends IRemoteBoundaryProps {
    Component: any;
    meta: any;
    componentId: string;
    sliceKey: string;
    reducer: any;
    owner: string;
}

function RemoteContent(props: IRemoteContentProps) {
    const {
        Component,
        meta,
        componentId,
        sliceKey,
        reducer,
        owner,
        module,
        fallback,
        name,
        children,
        ...rest
    } = props;
    const store = useStore();
    const controller = getStoreController(store);
    const global = !!(meta && meta.global);

    const client = useRemoteComponentData({
        enabled: !IS_SERVER_RUNTIME,
        component: Component,
        sliceKey: reducer ? sliceKey : undefined,
        reducer: reducer || undefined,
        owner,
        global,
        timeout: 3000,
    });

    let serverData: any;
    if (IS_SERVER_RUNTIME && controller) {
        if (reducer && !controller.hasSlice(sliceKey)) {
            controller.ensureSlice(sliceKey, reducer, {
                id: componentId,
                global,
                pageKey: global ? "" : controller.pageKey,
            });
        }
        if (typeof Component.getInitialData === "function" && controller.readData) {
            const result = controller.readData({
                component: Component,
                sliceKey,
                reducer: reducer || undefined,
                owner,
                global,
                params: controller.params || {},
                query: controller.query || {},
                body: {},
            });
            if (result && result.error) {
                controller.markRemoteUnavailable?.(owner, result.message || "remote getInitialData failed");
                return renderFallback(fallback);
            }
        }
        serverData = controller.getState ? controller.getState()[sliceKey] : undefined;
    }

    if (client.error) {
        return renderFallback(fallback);
    }

    const data = IS_SERVER_RUNTIME
        ? serverData
        : (client.data !== undefined ? client.data : serverData);

    return (
        <Component
            {...rest}
            data={data}
            {...(meta ? { __mizarBoundaryData: true } : {})}
        />
    );
}

/**
 * Single entry point for rendering a remote component on both SSR and client.
 *
 * The remote component is treated exactly like a component inside its own app:
 *  - connected component: its own reducer is mounted as
 *    `<pageKey>.<componentId>` and getInitialData fills that slice;
 *  - non-connected component: a generic page-scoped slice keeps the data prop
 *    valid through hydration.
 *
 * Data fetching is wrapped in a per-boundary Suspense boundary. That keeps a
 * slow/absent remote from suspending the whole page, and makes streaming SSR
 * hydration line up with the shell's fallback.
 */
export function RemoteBoundary(props: IRemoteBoundaryProps) {
    const {
        module,
        fallback,
        name,
        children,
        ...rest
    } = props;
    const { remoteName, exposeName } = splitModuleId(module);
    const store = useStore();
    const controller = getStoreController(store);
    const boot = getBoot();
    const bootUnavailable = !IS_SERVER_RUNTIME && boot && boot.remotes
        ? boot.remotes.unavailable?.[remoteName]
        : undefined;
    const skipForBoot = !!(bootUnavailable && (bootUnavailable.retryAfterMs || 0) > 0);
    const load = useRemoteComponent(module, skipForBoot ? bootUnavailable!.reason || "remote unavailable" : undefined);
    const Component = load.component;

    if (!Component) {
        controller?.markRemoteUnavailable?.(
            remoteName,
            String(load.status === "error" ? (load.error && load.error.message || load.error) : "remote component unavailable"),
        );
        return renderFallback(fallback);
    }

    const meta = Component.__mizarMeta;
    const componentId = (meta && meta.id) || `${remoteName}.${sanitizeKeyPart(exposeName)}`;
    const pageKey = controller ? controller.pageKey : "";
    const global = !!(meta && meta.global);
    const scoped = !global && !!pageKey && (!controller || controller.pageReducer !== componentId);
    const sliceKey = global
        ? globalSliceKey(componentId)
        : (scoped ? `${pageKey}.${componentId}` : componentId);
    const needsData = typeof Component.getInitialData === "function";
    const reducer = (meta && meta.reducer)
        || (needsData ? createGenericReducer() : null);
    const owner = (meta && meta.owner) || remoteName;
    const inlineCss = controller
        ? !!controller.inlineCss
        : !!(boot && boot.render && boot.render.remoteCss === "inline");
    const css = controller && controller.getRemoteCss
        ? controller.getRemoteCss(module)
        : (inlineCss ? getClientRemoteCss(module) : []);

    if (IS_SERVER_RUNTIME && controller && controller.remoteCollector) {
        controller.remoteCollector.add(module);
    }

    return (
        <RemoteErrorBoundary
            fallback={fallback}
            onError={(error) => {
                controller?.markRemoteUnavailable?.(remoteName, String(error && error.message || error));
            }}
        >
            {inlineCss && css.map((href: string) => (
                <link
                    key={`remote-css-${module}-${href}`}
                    rel="stylesheet"
                    href={href}
                    data-mizar-remote-css={href}
                />
            ))}
            <Suspense fallback={null}>
                <RemoteContent
                    {...rest}
                    module={module}
                    fallback={fallback}
                    name={name}
                    Component={Component}
                    meta={meta}
                    componentId={componentId}
                    sliceKey={sliceKey}
                    reducer={reducer}
                    owner={owner}
                />
            </Suspense>
        </RemoteErrorBoundary>
    );
}

export default RemoteBoundary;
