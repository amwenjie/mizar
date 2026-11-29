import React, { forwardRef, useEffect } from "react";
import { useComponentData } from "./libs/componentData.js";
import { globalSliceKey } from "./libs/globalState.js";
import {
    ModuleScopeProvider,
    useMizarStore,
    useOptionalModuleScope,
    type IModuleScope,
} from "./libs/moduleScope.js";
import { registerRedux } from "./libs/reducerRegistry.js";
import { getStoreController } from "./libs/storeController.js";

declare const IS_SERVER_RUNTIME;
declare const __MIZAR_REMOTE_NAME__: string;

const buildOwner: string = typeof __MIZAR_REMOTE_NAME__ === "string" && __MIZAR_REMOTE_NAME__
    ? __MIZAR_REMOTE_NAME__
    : "";

export interface IDefineStatefulOptions {
    /** true = one slice per store, retained across pages. */
    global?: boolean;
}

/**
 * v3 stateful module declaration (docs/框架设计宪法.md §7).
 *
 *   export default defineStateful(Page);
 *
 * It declares a reducer/scope and establishes a ModuleScope. It deliberately
 * does NOT inject state/dispatch props: hooks are the only state access path.
 * The compiler injects the reducer + path-derived ModuleId from the sibling
 * reducer.ts.
 */
export function defineStateful(
    component: any,
    reducer?: any,
    reducerName?: string,
    options: IDefineStatefulOptions = {},
): any {
    return createStatefulModule(component, reducer, reducerName, options);
}

export function defineGlobalStateful(
    component: any,
    reducer?: any,
    reducerName?: string,
): any {
    return createStatefulModule(component, reducer, reducerName, { global: true });
}

function createStatefulModule(
    component: any,
    reducer: any,
    reducerName: string | undefined,
    options: IDefineStatefulOptions,
): any {
    const baseName = reducerName || "";
    if (!component || !reducer || !baseName) {
        throw new Error(
            "[mizar] defineStateful requires compiler-injected reducer and module id. "
            + "Put the component in src/isomorphic/**/Xxx/index.tsx with a sibling reducer.ts.",
        );
    }
    const id = buildOwner ? `${buildOwner}.${baseName}` : baseName;
    const globalComponent = options.global === true;
    const meta = {
        version: 1,
        id,
        owner: buildOwner || undefined,
        reducer,
        reducerName: baseName,
        global: globalComponent,
        getInitialData: component && component.getInitialData,
    };

    const Scoped = forwardRef<any, any>((props, ref) => {
        const parentScope = useOptionalModuleScope();
        const contextStore = useMizarStore();
        const store = parentScope ? parentScope.store : contextStore;
        const controller = parentScope ? parentScope.controller : getStoreController(store);
        const pageKey = controller ? controller.pageKey : "";
        const pageReducer = controller ? controller.pageReducer : "";
        const isPage = !!id && pageReducer === id;
        const isGlobal = !!globalComponent && !!id && !isPage && !id.startsWith("__");
        const scoped = !isGlobal && !!id && !!pageKey && !isPage && !id.startsWith("__");
        const sliceKey = isGlobal ? globalSliceKey(id) : (scoped ? `${pageKey}.${id}` : id);
        const mounted = !!(scoped || isGlobal);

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
            enabled: mounted && !!reducer && props.data === undefined,
            component,
            reducer,
            sliceKey,
            meta,
            global: isGlobal,
        });

        const scope: IModuleScope = {
            store,
            controller: controller || null,
            pageKey,
            moduleId: id,
            scopeKey: sliceKey,
            owner: buildOwner || undefined,
            global: isGlobal,
            page: isPage,
            dispatchMode: isPage ? "page" : "scoped",
        };
        const { __mizarBoundaryData, ...rest } = props;
        return React.createElement(
            ModuleScopeProvider,
            { value: scope },
            React.createElement(component, { ...rest, ref }),
        );
    });

    Scoped.displayName = `MizarStateful(${component && (component.displayName || component.name) || "Component"})`;
    (Scoped as any).WrappedComponent = component;
    if (component && component.getInitialData) {
        (Scoped as any).getInitialData = component.getInitialData;
    }
    (Scoped as any).__mizarMeta = meta;
    if (!buildOwner) {
        registerRedux(reducer, baseName, Scoped, undefined, { global: globalComponent });
    }
    return Scoped;
}
