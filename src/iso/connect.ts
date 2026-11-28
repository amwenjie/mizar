import React, { forwardRef, useEffect } from "react";
import { connect as reduxConnect, useStore } from "react-redux";
import { bindActionCreators, Reducer } from "redux";
import type { ElementType } from "react";
import { useComponentData } from "./libs/componentData.js";
import { globalSliceKey } from "./libs/globalState.js";
import { registerRedux } from "./libs/reducerRegistry.js";
import { getStoreController, tagAction } from "./libs/storeController.js";

declare const IS_SERVER_RUNTIME;
declare const __MIZAR_REMOTE_NAME__: string;

const buildOwner: string = typeof __MIZAR_REMOTE_NAME__ === "string" && __MIZAR_REMOTE_NAME__
    ? __MIZAR_REMOTE_NAME__
    : "";

export interface IMizarComponentEnhancerWithProps {
    (component: ElementType): ElementType
    (component: ElementType, reducer: Reducer): ElementType
    (component: ElementType, reducerName: string): ElementType
    (component: ElementType, subComponents: ElementType[]): ElementType
    (component: ElementType, reducer: Reducer, reducerName: string): ElementType
    (component: ElementType, reducer: Reducer, subComponents: ElementType[]): ElementType
    (component: ElementType, reducerName: string, subComponents: ElementType[]): ElementType
    (component: ElementType, reducer: Reducer, reducerName: string, subComponents: ElementType[]): ElementType
}

export interface IMizarConnect {
    (
        mapStateToProps?,
        mapDispatchToProps?,
        mergeProps?,
        options?
    ): IMizarComponentEnhancerWithProps;
}

/**
 * Compatibility view for a custom mapStateToProps written against the old
 * static reducerName (`state.Counting`). The real slice key is page-scoped
 * (`state["ArticleDetail.Counting"]`).
 */
function createStateView(state: any, sliceKey: string, reducerName: string): any {
    if (!state || !reducerName || sliceKey === reducerName) {
        return state;
    }
    if (typeof Proxy !== "function") {
        return { ...state, [reducerName]: state[sliceKey] };
    }
    return new Proxy(state, {
        get(target, prop) {
            if (prop === reducerName) {
                return target[sliceKey];
            }
            return target[prop];
        },
        has(target, prop) {
            return prop === reducerName || prop in target;
        },
        ownKeys(target) {
            const keys = Reflect.ownKeys(target).filter((key) => key !== reducerName);
            if (!keys.includes(reducerName)) {
                keys.push(reducerName);
            }
            return keys;
        },
        getOwnPropertyDescriptor(target, prop) {
            if (prop === reducerName) {
                return {
                    enumerable: true,
                    configurable: true,
                    value: target[sliceKey],
                };
            }
            return Object.getOwnPropertyDescriptor(target, prop);
        },
    });
}

function safeInitial(reducer?: Reducer): any {
    if (!reducer) {
        return {};
    }
    try {
        const initial = reducer(undefined, { type: "@@mizar/INIT" });
        return initial !== null && typeof initial === "object" ? initial : {};
    } catch {
        return {};
    }
}

const mizarConnect = (function mizarConnect<TStateProps, TDispatchProps, TOwnProps>(
    mapStateToProps?,
    mapDispatchToProps?,
    mergeProps?,
    options?,
) {
    return (component: any, reducer?: Reducer, reducerName?: string, subComponents?: any[]) => {
        const baseName = reducerName || "";
        const id = baseName ? (buildOwner ? `${buildOwner}.${baseName}` : baseName) : "";
        const globalComponent = !!(options && (options as any).mizarGlobal);
        const meta = reducer && id
            ? {
                version: 1,
                id,
                owner: buildOwner || undefined,
                reducer,
                reducerName: baseName,
                global: globalComponent,
                getInitialData: component && component.getInitialData,
            }
            : null;

        const connectedCache = new Map<string, any>();

        /**
         * A page-scoped component dispatches tagged with its own slice key.
         * That keeps sibling components on the same page from reacting to an
         * action type that happens to be shared (e.g. micro_1/micro_2 both
         * dispatch "vAddCount"). Page-level dispatch (the page component's own
         * props.dispatch) stays untagged and keeps normal Redux semantics.
         */
        const createScopedDispatch = (dispatch: any, sliceKey: string) => {
            const scoped = (action: any) => {
                if (typeof action === "function") {
                    return dispatch((innerDispatch: any, getState: any, extra: any) => (
                        action(scoped, getState, extra)
                    ));
                }
                return dispatch(tagAction(action, sliceKey, true));
            };
            return scoped;
        };

        const getConnected = (sliceKey: string, scoped: boolean) => {
            const cacheKey = `${sliceKey || ""}|${scoped ? 1 : 0}`;
            const cached = connectedCache.get(cacheKey);
            if (cached) {
                return cached;
            }
            const defaultState = safeInitial(reducer);
            const mapState = mapStateToProps
                ? (state, ownProps) => mapStateToProps(
                    createStateView(state, sliceKey, baseName),
                    ownProps,
                )
                : (state) => {
                    const slice = state && sliceKey ? state[sliceKey] : undefined;
                    return { ...(slice !== undefined && slice !== null ? slice : defaultState) };
                };
            let resolvedMapDispatch = mapDispatchToProps;
            if (scoped) {
                resolvedMapDispatch = (dispatch: any, ownProps: any) => {
                    const scopedDispatch = createScopedDispatch(dispatch, sliceKey);
                    if (!mapDispatchToProps) {
                        return { dispatch: scopedDispatch };
                    }
                    if (typeof mapDispatchToProps === "function") {
                        return mapDispatchToProps(scopedDispatch, ownProps);
                    }
                    return bindActionCreators(mapDispatchToProps as any, scopedDispatch);
                };
            }
            const connected = reduxConnect<any, any, any>(
                mapState,
                resolvedMapDispatch as any,
                mergeProps,
                options,
            )(component);
            connectedCache.set(cacheKey, connected);
            return connected;
        };

        const Scoped = forwardRef<any, any>((props, ref) => {
            const store = useStore();
            const controller = getStoreController(store);
            const pageKey = controller ? controller.pageKey : "";
            const pageReducer = controller ? controller.pageReducer : "";
            const isPage = !!id && pageReducer === id;
            const isGlobal = !!globalComponent && !!id && !isPage && !id.startsWith("__");
            const scoped = !isGlobal && !!(id && pageKey && !isPage && !id.startsWith("__"));
            const sliceKey = isGlobal ? globalSliceKey(id) : (scoped ? `${pageKey}.${id}` : id);
            const mounted = !!(scoped || isGlobal);

            // Server: late loadable/remote components mount their slice before
            // rendering. Browser: the effect below does it after hydration.
            if (IS_SERVER_RUNTIME && reducer && id && mounted && controller && !controller.hasSlice(sliceKey)) {
                controller.ensureSlice(sliceKey, reducer, {
                    id,
                    global: isGlobal,
                    pageKey: isGlobal ? "" : pageKey,
                });
            }
            useEffect(() => {
                if (IS_SERVER_RUNTIME || !reducer || !id || !mounted || !controller) {
                    return;
                }
                if (!controller.hasSlice(sliceKey)) {
                    controller.ensureSlice(sliceKey, reducer, {
                        id,
                        global: isGlobal,
                        pageKey: isGlobal ? "" : pageKey,
                    });
                }
            }, [controller, id, isGlobal, mounted, pageKey, reducer, sliceKey]);

            useComponentData({
                enabled: mounted && !!reducer && !props.__mizarBoundaryData && props.data === undefined,
                component,
                reducer,
                sliceKey,
                meta,
                global: isGlobal,
            });

            const Connected = getConnected(sliceKey, mounted);
            const { __mizarBoundaryData, ...rest } = props;
            return React.createElement(Connected, { ...rest, ref });
        });

        Scoped.displayName = `MizarConnect(${component && (component.displayName || component.name) || "Component"})`;
        (Scoped as any).WrappedComponent = component;
        if (component && component.getInitialData) {
            (Scoped as any).getInitialData = component.getInitialData;
        }
        if (meta) {
            (Scoped as any).__mizarMeta = meta;
        }
        // A remote container build (__MIZAR_REMOTE_NAME__ defined) is consumed
        // by a host: the host mounts reducers from meta, so do not pollute the
        // remote copy's local registry. The app's own SPA build has no owner and
        // keeps the historical registration path.
        if (!buildOwner && reducer && baseName) {
            registerRedux(reducer, baseName, Scoped, subComponents, { global: globalComponent });
        }
        return Scoped;
    };
}) as any as IMizarConnect;

/**
 * Cross-page component state.
 *
 *   const GlobalCart = connectGlobal()(CartIcon);
 *
 * The slice is `__global.<componentId>`; one per store/SPA, retained across
 * client-side navigation, and its getInitialData runs once per SSR request /
 * browser store instead of once per page. Rendering location does not matter.
 */
export function connectGlobal(
    mapStateToProps?,
    mapDispatchToProps?,
    mergeProps?,
    options?,
): IMizarComponentEnhancerWithProps {
    return (mizarConnect as any)(
        mapStateToProps,
        mapDispatchToProps,
        mergeProps,
        { ...(options || {}), mizarGlobal: true },
    );
}

export {
    reduxConnect,
    mizarConnect as connect,
};
