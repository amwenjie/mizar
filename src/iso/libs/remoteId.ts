/** Parse an expose id such as "micro_1/counting". Browser and server shared. */
export function splitModuleId(moduleId: string): { remoteName: string; exposeName: string } {
    const slash = moduleId.indexOf("/");
    return slash > 0
        ? { remoteName: moduleId.slice(0, slash), exposeName: moduleId.slice(slash + 1) }
        : { remoteName: moduleId, exposeName: "" };
}

/** Strict variant for paths that must resolve an expose (client loader). */
export function parseModuleId(moduleId: string): { remoteName: string; exposeName: string } {
    const parsed = splitModuleId(moduleId);
    if (!parsed.exposeName) {
        throw new Error(`[mizar] invalid remote module id "${moduleId}", expected "remote/expose"`);
    }
    return parsed;
}
