import { createHash, randomBytes, timingSafeEqual } from "crypto";

/*
    Which client may call the API with which `x-api-key`.

     - SERVER.SECRET_API_KEY: the main key, valid on every route (as always). It is one more key of the list below.
     - SERVER.API_KEYS (2.1): [{ "id": "web", "name": "Web", "hash": "<sha256 of the key>", "enabled": true }]. One key for the web
       and one for each mobile app: a key that leaks is turned off (enabled: false) without touching the others. Only the
       SHA-256 of the key is stored; `npm run tenshi apikey create` makes one and shows its value once. Every key opens
       every route, like the main one; the id (never the value) goes to the logs and the audit.
     - SERVER.SCOPED_API_KEYS (optional): [{ "NAME": "partner-web", "KEY": "...", "ROUTES": ["/auth/login", "/udc/*"] }].
       Each one opens only its routes, so a key that leaks from one client (a web front end, a
       partner) cannot reach the rest of the API.

    Keys are compared in constant time (hashed first, so their lengths never leak either).
*/

/** One key of SERVER.API_KEYS: the id for the logs, a name, the SHA-256 (hex) of the key and whether it works. */
export interface ApiKeyEntry {
    id: string;
    name: string;
    hash: string;
    enabled: boolean;
}

/** The settings this check reads (SERVER of tenshi-config.json). */
export interface ApiKeySettings {
    SECRET_API_KEY: string;
    SCOPED_API_KEYS?: Array<{ NAME: string; KEY: string; ROUTES: string[] }> | null;
    API_KEYS?: ApiKeyEntry[] | null;
}

/** Which key matched: "main", the NAME of a scoped key, the name of a key of API_KEYS, or null (not valid for this route). */
export type ApiKeyClient = string | null;

/** The key that matched: its id (what the logs and the audit keep, never the value) and its name. */
export interface ApiKeyMatch {
    id: string;
    name: string;
}

/** The id of a key in the logs: letters, digits and . _ - (up to 64). */
export const API_KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** SHA-256 of a key in hex: what SERVER.API_KEYS stores. */
export function hashApiKey(key: string): string {
    return createHash("sha256").update(key, "utf8").digest("hex");
}

/** A new key (shown once to its owner) and the hash that is stored. */
export function generateApiKey(): { key: string; hash: string } {
    const key = `tnsh_${randomBytes(32).toString("base64url")}`;
    return { key, hash: hashApiKey(key) };
}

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

/** Whether the key [given] has the hash [hash] (hex), in constant time. A hash that is not 64 hex characters never matches. */
export function matchesHash(given: unknown, hash: unknown): boolean {
    if (typeof given !== "string" || given === "" || typeof hash !== "string" || !/^[0-9a-fA-F]{64}$/.test(hash)) return false;
    return timingSafeEqual(createHash("sha256").update(given, "utf8").digest(), Buffer.from(hash, "hex"));
}

/**
 * Whether [path] is one of [routes]: an exact path ("/auth/login") or a prefix ending in "/*"
 * ("/udc/*" opens "/udc/..." but not "/udcx").
 */
export function routeAllowed(path: string, routes: string[] | null | undefined): boolean {
    return (routes ?? []).some(route =>
        typeof route === "string" && (route.endsWith("/*") ? path.startsWith(route.slice(0, -1)) : path === route));
}

/** Which key sent this `x-api-key` for this route (null = refuse). Every key is compared, so the time does not tell which one matched. */
export function apiKeyMatch(given: unknown, path: string, settings: ApiKeySettings): ApiKeyMatch | null {
    let found: ApiKeyMatch | null = null;
    const remember = (match: ApiKeyMatch) => { if (found === null) found = match; };
    if (sameSecret(given, settings.SECRET_API_KEY)) remember({ id: "main", name: "main" });
    for (const entry of settings.API_KEYS ?? []) {
        if (entry?.enabled === true && matchesHash(given, entry.hash)) remember({ id: String(entry.id), name: String(entry.name || entry.id) });
    }
    for (const scoped of settings.SCOPED_API_KEYS ?? []) {
        // A scoped key equal to the main key would open everything through the main check: never trusted
        if (sameSecret(scoped?.KEY, settings.SECRET_API_KEY)) continue;
        if (sameSecret(given, scoped?.KEY) && routeAllowed(path, scoped.ROUTES)) {
            remember({ id: `scoped:${String(scoped.NAME || "scoped")}`, name: String(scoped.NAME || "scoped") });
        }
    }
    return found;
}

/** Which client sent this `x-api-key` for this route: "main", the name of the key, or null (refuse). */
export function apiKeyClient(given: unknown, path: string, settings: ApiKeySettings): ApiKeyClient {
    const match = apiKeyMatch(given, path, settings);
    return match === null ? null : match.id === "main" ? "main" : match.name;
}