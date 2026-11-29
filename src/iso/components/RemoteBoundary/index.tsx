import React, { Suspense, useEffect, useState } from "react";
import { useMizarStore } from "../../libs/moduleScope.js";
import { getBoot, getBootRemoteAssets } from "../../libs/boot.js";
import { getRemoteComponent } from "../../libs/remoteLoaders.js";
import {
    getRemoteFailure,
    getRemoteInfo,
    loadRemoteExpose,
    markRemoteFailure,
} from "../../libs/remoteRuntime.js";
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

/**
 * Single entry point for rendering a remote component on both SSR and client.
 *
 * The remote component uses the SAME module runtime as a local component:
 * its defineStateful()/hooks establish the scope, read data through the shared
 * store controller, and resolve the remote DataTransport by owner. The boundary
 * only loads the module, injects CSS, and provides an error/fallback shell.
 */
export function RemoteBoundary(props: IRemoteBoundaryProps) {
    const {
        module,
        fallback,
        name,
        children,
        ...rest
    } = props;
    const { remoteName } = splitModuleId(module);
    const store = useMizarStore();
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
                <Component {...rest} />
            </Suspense>
        </RemoteErrorBoundary>
    );
}

export default RemoteBoundary;
