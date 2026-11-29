import type { IAppRouter } from "../../../interface.js";
import { matchesPattern } from "../../../iso/libs/apps.js";
import {
    flattenFullPatterns,
    getFirstSegment,
    isCatchAllRoute,
} from "../../../iso/libs/routePaths.js";

interface IOwnershipBucket {
    app: IAppRouter;
    pattern: string;
}

interface IOwnershipIndex {
    bySegment: Map<string, IOwnershipBucket[]>;
    dynamic: IOwnershipBucket[];
    catchAllApps: IAppRouter[];
}

// A multi-SPA site usually has a handful of apps but hundreds of routes.
// Flattening + matching every pattern on every request was O(apps * routes).
// The index is built once per app table and keyed by the first literal segment.
const indexCache = new WeakMap<IAppRouter[], IOwnershipIndex>();

function buildIndex(apps: IAppRouter[]): IOwnershipIndex {
    const bySegment = new Map<string, IOwnershipBucket[]>();
    const dynamic: IOwnershipBucket[] = [];
    const catchAllApps: IAppRouter[] = [];
    for (const app of apps) {
        const patterns = (app as any).fullPatterns as string[] | undefined
            || flattenFullPatterns(app.pageRouter, app.basePath);
        for (const pattern of patterns) {
            const bucket: IOwnershipBucket = { app, pattern };
            const segment = getFirstSegment(pattern);
            if (segment === "*") {
                dynamic.push(bucket);
            } else {
                const list = bySegment.get(segment) || [];
                list.push(bucket);
                bySegment.set(segment, list);
            }
        }
        if ((app.pageRouter || []).some(isCatchAllRoute)) {
            catchAllApps.push(app);
        }
    }
    return { bySegment, dynamic, catchAllApps };
}

function getIndex(apps: IAppRouter[]): IOwnershipIndex {
    let index = indexCache.get(apps);
    if (!index) {
        index = buildIndex(apps);
        indexCache.set(apps, index);
    }
    return index;
}

/**
 * Resolve which SPA owns a URL.
 *
 * Every app exposes full page URLs = its optional basePath + its route paths.
 * Ownership compares the request URL against those FULL patterns (never against
 * the basePath alone), so:
 *   - basePath is optional and purely a URL prefix; adding "/admin" to an app
 *     does not change how same/cross-SPA is decided;
 *   - the catch-all ("*" / notFound) never claims ownership;
 *   - the most specific pattern (longest) wins;
 *   - when no pattern matches, only a catch-all app whose basePath contains the
 *     URL renders the 404; otherwise PageRouter calls next() and the framework
 *     terminal 404 runs.
 */
export function selectApp(apps: IAppRouter[], pathname: string): IAppRouter | null {
    const index = getIndex(apps);
    const { pathname: cleanPath } = splitPath(pathname);
    const first = getFirstSegment(cleanPath);
    const candidates = first === "*"
        ? index.dynamic
        : [...(index.bySegment.get(first) || []), ...index.dynamic];

    let best: IAppRouter | null = null;
    let bestScore = -1;
    for (const { app, pattern } of candidates) {
        if (pattern.length > bestScore && matchesPattern(pattern, cleanPath)) {
            best = app;
            bestScore = pattern.length;
        }
    }
    if (best) {
        return best;
    }
    // A catch-all only owns URLs inside its own basePath. Otherwise an unknown
    // URL such as Chrome DevTools' /.well-known/... would be captured by an
    // arbitrary "/admin" app and rendered through a basename router that cannot
    // match it. No owner => PageRouter calls next() => terminal 404.
    return index.catchAllApps.find(app => isWithinBase(cleanPath, app.basePath)) || null;
}

function isWithinBase(pathname: string, basePath: string): boolean {
    const base = basePath === "/" ? "" : basePath.replace(/\/$/, "");
    return !base || pathname === base || pathname.startsWith(`${base}/`);
}

function splitPath(pathname: string): { pathname: string } {
    const index = pathname ? pathname.indexOf("?") : -1;
    return { pathname: index > -1 ? pathname.slice(0, index) : pathname };
}
