import { createHash, timingSafeEqual } from "crypto";

/*
    Which client may call the API with which `x-api-key`.

     - SERVER.SECRET_API_KEY: the main key, valid on every route (as always).
     - SERVER.SCOPED_API_KEYS (optional): [{ "NAME": "partner-web", "KEY": "...", "ROUTES": ["/auth/login", "/udc/*"] }].
       Each one opens only its routes, so a key that leaks from one client (a web front end, a
       partner) cannot reach the rest of the API.

    Keys are compared in constant time (hashed first, so their lengths never leak either).
*/

/** The settings this check reads (SERVER of tenshi-config.json). */
export interface ApiKeySettings {
    SECRET_API_KEY: string;
    SCOPED_API_KEYS?: Array<{ NAME: string; KEY: string; ROUTES: string[] }> | null;
}

/** Which key matched: "main", the NAME of a scoped key, or null (not valid for this route). */
export type ApiKeyClient = string | null;

/**
 * Compares a key that came in a header with the expected one in constant time.
 * @returns true only when both are the same non-empty text
 */
export function sameSecret(given: unknown, expected: string | null | undefined): boolean {
    if (typeof given !== "string" || given === "" || typeof expected !== "string" || expected === "") return false;
    const givenHash = createHash("sha256").update(given).digest();
    const expectedHash = createHash("sha256").update(expected).digest();
    return timingSafeEqual(givenHash, expectedHash);
}

/**
 * Whether [path] is one of [routes]: an exact path ("/auth/login") or a prefix ending in "/*"
 * ("/udc/*" opens "/udc/..." but not "/udcx").
 */
export function routeAllowed(path: string, routes: string[] | null | undefined): boolean {
    return (routes ?? []).some(route =>
        typeof route === "string" && (route.endsWith("/*") ? path.startsWith(route.slice(0, -1)) : path === route));
}

/** Which client sent this `x-api-key` for this route (null = refuse). */
export function apiKeyClient(given: unknown, path: string, settings: ApiKeySettings): ApiKeyClient {
    if (sameSecret(given, settings.SECRET_API_KEY)) return "main";
    for (const scoped of settings.SCOPED_API_KEYS ?? []) {
        // A scoped key equal to the main key would open everything through the main check: never trusted
        if (sameSecret(scoped?.KEY, settings.SECRET_API_KEY)) continue;
        if (sameSecret(given, scoped?.KEY) && routeAllowed(path, scoped.ROUTES)) {
            return String(scoped.NAME || "scoped");
        }
    }
    return null;
}
