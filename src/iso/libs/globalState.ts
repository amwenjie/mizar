/**
 * Cross-page component state.
 *
 * A page-scoped component gets a new slice for every page
 * (`<pageKey>.<componentId>`). A global component is the deliberate opposite:
 * one slice per store/SPA, retained across client-side navigation and shared by
 * every page that renders it.
 *
 * The reserved prefix keeps global slices out of the page namespace without
 * requiring apps.json / SPA names. Remote globals include the owner, e.g.
 * `__global.micro_1.CartIcon`.
 */
export const GLOBAL_SLICE_PREFIX = "__global.";
export const GLOBAL_DATA_SIGNATURE = "@@mizar/global";

export function globalSliceKey(componentId: string): string {
    if (!componentId) {
        return "";
    }
    return componentId.startsWith(GLOBAL_SLICE_PREFIX)
        ? componentId
        : `${GLOBAL_SLICE_PREFIX}${componentId}`;
}

export function isGlobalSliceKey(key: string): boolean {
    return typeof key === "string" && key.startsWith(GLOBAL_SLICE_PREFIX);
}
