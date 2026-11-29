/**
 * Canonical module-state hooks (docs/框架设计宪法.md §7).
 *
 * `defineStateful()` declares a stateful module; these hooks access it. There is no
 * second state system: do not use useReducer/useState for module store state,
 * and do not read module state through an external selector library.
 */
export {
    useModuleState,
    useModuleDispatch,
    useModuleContext,
    usePageState,
    usePageDispatch,
    useGlobalState,
    useGlobalDispatch,
} from "./libs/moduleScope.js";

export { useAppNavigate } from "./libs/navigation.js";

export type {
    IModuleScope,
    ModuleDispatchMode,
} from "./libs/moduleScope.js";
