import type { IAppRouter } from "../../../interface.js";
import { flattenFullPatterns } from "../../../iso/libs/routePaths.js";

export interface IRouteConflict {
    path: string;
    apps: string[];
}

/**
 * A multi-SPA deploy is ONE website: page URLs are a single namespace, so the
 * same full URL cannot belong to two SPAs. The comparison uses full patterns
 * (basePath included), so "/admin/article/:id" and "/user/article/:id" are not
 * conflicts. Exact pattern duplicates are detected at startup; semantic overlaps
 * such as "/a/:id" vs "/a/:slug" remain the developer's responsibility.
 */
export function findRouteConflicts(apps: IAppRouter[]): IRouteConflict[] {
    const owners = new Map<string, string[]>();
    for (const app of apps) {
        for (const pattern of flattenFullPatterns(app.pageRouter, app.basePath)) {
            const names = owners.get(pattern) || [];
            if (!names.includes(app.name)) {
                names.push(app.name);
            }
            owners.set(pattern, names);
        }
    }
    const conflicts: IRouteConflict[] = [];
    for (const [path, names] of owners) {
        if (names.length > 1) {
            conflicts.push({ path, apps: names });
        }
    }
    return conflicts;
}

export function assertNoRouteConflicts(apps: IAppRouter[]): void {
    const conflicts = findRouteConflicts(apps);
    if (conflicts.length === 0) {
        return;
    }
    const detail = conflicts
        .map(item => `${item.path} (${item.apps.join(", ")})`)
        .join("; ");
    throw new Error(
        "mizar route conflict: one page URL is declared by multiple SPAs: "
        + `${detail}. All SPAs share one website URL namespace, so every page URL `
        + "must be unique — give one of them a different URL or a different basePath.",
    );
}
