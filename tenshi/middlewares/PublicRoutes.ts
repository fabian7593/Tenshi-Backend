/**
 * Which requests skip the JWT or the API key (HTTP_REQUEST.REQUEST_WITHOUT_JWT / REQUEST_WITHOUT_API_KEY).
 *
 * Before, an entry was searched as a piece of text anywhere in the path the client sent
 * (req.path.includes("/login")), so "/login_history/get_all", or a private route whose URL
 * parameter was "login", became public. Now:
 *
 *  1. the path is resolved to the route of the app it lands on (same path and HTTP method, as
 *     Express will dispatch it), and the entry is compared with that route as the code wrote it;
 *  2. an entry matches a route when it is exactly the route ("/auth/login",
 *     "/refresh_token/:refreshToken"), or the route without its trailing parameters
 *     ("/refresh_token" for "/refresh_token/:refreshToken"). Nothing else: "/login" no longer
 *     opens "/auth/login" nor "/login_history/get_all";
 *  3. an entry ending in "/*" opens every route below it ("/public/*"); use it with care;
 *  4. a path that lands on no route is public only when it is exactly an entry.
 *
 * Comparisons ignore letter case and a trailing slash, like the Express router does by default.
 */

/** One route of the app: how the code wrote it, its methods and whether a path lands on it (as Express matches it). */
export interface AppRoute {
    pattern: string;
    methods: Set<string>;
    matches: (path: string) => boolean;
}

const routesByApp = new WeakMap<object, AppRoute[]>();

/**
 * The routes of an Express 5 app (including the routers mounted on "/", like every GenericRoutes).
 * Read once per app and cached: all routes are registered before the first request.
 * null when they cannot be read.
 */
export function routesOf(app: any): AppRoute[] | null {
    const cached = app ? routesByApp.get(app) : undefined;
    if (cached) return cached;
    const stack = app?.router?.stack;
    if (!Array.isArray(stack)) return null;

    const routes: AppRoute[] = [];
    const walk = (layers: any[]) => {
        for (const layer of layers) {
            if (layer?.route && typeof layer.route.path === "string" && typeof layer.match === "function") {
                const methods = new Set<string>(
                    Object.keys(layer.route.methods ?? {}).filter(m => layer.route.methods[m]).map(m => m.toUpperCase())
                );
                // Layer.match of the Express 5 router only reads the path: it returns the match and changes nothing
                routes.push({ pattern: layer.route.path, methods, matches: (path: string) => Boolean(layer.match(path)) });
            } else if (Array.isArray(layer?.handle?.stack) && layer?.slash === true) {
                // A router mounted on "/": its routes see the whole path
                walk(layer.handle.stack);
            }
        }
    };
    walk(stack);
    if (routes.length === 0) return null;
    routesByApp.set(app, routes);
    return routes;
}

/** Lower case, one leading slash, no repeated or trailing slash. */
export function normalizeRoutePath(value: string): string {
    const collapsed = ("/" + String(value ?? "").trim()).replace(/\/{2,}/g, "/").toLowerCase();
    return collapsed.length > 1 ? collapsed.replace(/\/+$/, "") : collapsed;
}

/** The route as the code wrote it, with every parameter written as ":" ("/refresh_token/:"). */
function fixedTextOf(pattern: string): string {
    return normalizeRoutePath(pattern).replace(/:[^/]+/g, ":");
}

/**
 * Whether a configuration entry matches a route pattern.
 *
 * @param entry - "/auth/login", "/refresh_token", "/refresh_token/:refreshToken" or "/public/*"
 * @param pattern - the route as the code wrote it ("/refresh_token/:refreshToken")
 */
export function entryMatchesPattern(entry: string, pattern: string): boolean {
    const route = fixedTextOf(pattern);
    const rawEntry = String(entry ?? "").trim();

    if (rawEntry.endsWith("/*")) {
        const base = fixedTextOf(rawEntry.slice(0, -2));
        return route === base || route.startsWith(base === "/" ? "/" : base + "/");
    }

    const wanted = fixedTextOf(rawEntry);
    if (route === wanted) return true;

    // The entry without the trailing parameters of the route: "/refresh_token" for "/refresh_token/:"
    if (route.startsWith(wanted + "/")) {
        return /^(\/:)+$/.test(route.slice(wanted.length));
    }
    return false;
}

/**
 * The route Express will dispatch [path] with [method] to (the first that matches), or null.
 */
export function findRoute(routes: AppRoute[], path: string, method: string): AppRoute | null {
    const upper = String(method ?? "GET").toUpperCase();
    for (const route of routes) {
        if (!route.matches(path)) continue;
        const handlesMethod = route.methods.has(upper) || route.methods.has("_ALL")
            || (upper === "HEAD" && route.methods.has("GET"));
        if (handlesMethod) return route;
    }
    return null;
}

/**
 * Whether [path] is public for a list of HTTP_REQUEST.
 *
 * @param entries - REQUEST_WITHOUT_JWT or REQUEST_WITHOUT_API_KEY
 * @param path - req.path
 * @param method - req.method
 * @param routes - routesOf(req.app); null when they cannot be read (then only exact entries match)
 */
export function isPublicPath(entries: string[], path: string, method: string, routes: AppRoute[] | null): boolean {
    if (!Array.isArray(entries) || entries.length === 0) return false;

    const normalizedPath = normalizeRoutePath(path);
    const exactEntries = entries.filter(e => !String(e).includes(":") && !String(e).endsWith("/*"));
    const isExactEntry = exactEntries.some(entry => normalizeRoutePath(entry) === normalizedPath);

    if (routes !== null) {
        const route = findRoute(routes, path, method);
        // The route the request lands on decides (its method included)
        if (route !== null) {
            return entries.some(entry => entryMatchesPattern(entry, route.pattern));
        }
        // Lands on no route (it will be a 404): public only when it is exactly an entry
        return isExactEntry;
    }

    // Without the routes: exact entries and "/*" entries on the raw path
    return isExactEntry || entries.some(entry => String(entry).endsWith("/*") && entryMatchesPattern(entry, normalizedPath));
}
