/**
 * Request-scoped remote render collector.
 *
 * The collector itself is stored on the store controller (per server request),
 * not in a React context: a nested remote runs a different mizar copy, so a
 * context object would be a different instance. The store is the shared object.
 */
export interface IRemoteCollector {
    add(moduleId: string): void;
    list(): string[];
}

export function createRemoteCollector(): IRemoteCollector {
    const used = new Set<string>();
    return {
        add(moduleId: string) {
            if (moduleId) {
                used.add(moduleId);
            }
        },
        list() {
            return Array.from(used);
        },
    };
}
