/*
    The rules of a configuration change made while the server runs (hot reload). ConfigManager
    watches the file and calls these helpers; they never read files or log anything themselves.

     1. parseCandidate(): the new text must be a JSON object that still has every section of the
        file in use. A file half-way saved, or with a typo, is refused and the configuration in use stays.
     2. missingRequiredKey(): the keys the server cannot live without, looked for once the environment
        variables are applied: a project keeps its secrets there and leaves them empty in the file.
     3. changedKeys(): which keys changed, as dotted names ("MODULES.ai"), never their values (the
        log prints them, and a value can be a secret).
     4. restartKeysOf(): which of those keys only take effect after a restart (see RESTART_KEYS).
     5. applyInPlace(): the new values are written INSIDE the objects already in use, so a module
        that kept `config` or `config.AI` reads the new values the next time it looks.
*/

type Json = Record<string, any>;

/**
 * Keys that are read once at start: a change is applied to the object, but it takes effect only
 * after a restart (pm2 reload). A key here covers everything below it ("DB" = DB.HOST, DB.PORT...).
 */
export const RESTART_KEYS: ReadonlyArray<string> = Object.freeze([
    // The listening socket and how the process stops
    "SERVER.PORT",
    "SERVER.SHUTDOWN_TIMEOUT_MS",
    // Turning the watcher on or off needs a new start
    "SERVER.CONFIG_HOT_RELOAD",
    // The connection and its pool are opened once (migrations ran on them)
    "DB",
    // The vector tables and their index come from migrations (the module vector is turned on in
    // MODULES: a module this process did not load at start needs a restart, see tenshi/modules)
    "VECTOR.DIMENSIONS",
    "VECTOR.DISTANCE",
    "VECTOR.M",
    // The scheduler starts its jobs once
    "JOBS.ENABLED",
    "JOBS.TIMEZONE",
    // The regular expressions are loaded once by jsonUtils
    "URL_FILES.REGEX_JSON",
    // Single or multi-tenant: the process keeps the mode it read at start (tenshi/tenancy/Tenancy.ts)
    "TENANCY.MODE",
    // The cache driver is built once at start (tenshi/cache/CacheFactory.ts); the other CACHE keys are read on every use
    "CACHE.DRIVER",
    "CACHE.PREFIX",
    "CACHE.MAX_KEYS",
    "CACHE.REDIS",
]);

/** Keys under a restart key that are read on every use anyway (they apply without a restart). */
export const LIVE_KEYS: ReadonlyArray<string> = Object.freeze([
    "DB.TRANSACTION_RETRIES",
    "DB.TRANSACTION_RETRY_DELAY_MS",
]);

/** Without these the server cannot work: a configuration without them is never taken. */
const REQUIRED_PATHS: ReadonlyArray<string> = ["SERVER.PORT", "DB.HOST", "DB.NAME", "JWT.MAIN_TOKEN.SECRET_KEY"];

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

function valueAt(source: Json, dotted: string): unknown {
    return dotted.split(".").reduce<unknown>((value, key) => (isObject(value) ? value[key] : undefined), source);
}

/** " (line 3, column 14)" from the position JSON.parse reports, or "" when it reports none. */
function jsonErrorPlace(text: string, error: any): string {
    const message = String(error?.message ?? "");
    const position = message.match(/position (\d+)/);
    if (position) {
        const before = text.slice(0, Number(position[1]));
        const line = before.split("\n").length;
        const column = before.length - before.lastIndexOf("\n");
        return ` (line ${line}, column ${column})`;
    }
    return /end of JSON input/i.test(message) ? " (it ends too soon: the file may be half saved)" : "";
}

/** What parseCandidate answers: the new configuration, or why it was refused. */
export type CandidateResult = { config: Json; problem: null } | { config: null; problem: string };

/**
 * Reads the text of a new configuration file. [previous] is the file in use as it was read (before
 * the environment variables and the defaults): a section it has must still be there.
 */
export function parseCandidate(text: string, previous: Json): CandidateResult {
    let parsed: unknown;
    try {
        // A byte order mark at the start (some Windows editors write it) is not part of the JSON
        parsed = JSON.parse(String(text ?? "").replace(/^﻿/, ""));
    } catch (error: any) {
        // Only WHERE the error is: the message of JSON.parse can quote the text around it (a secret)
        return { config: null, problem: `it is not valid JSON${jsonErrorPlace(String(text ?? ""), error)}` };
    }
    if (!isObject(parsed)) {
        return { config: null, problem: "it is not a JSON object" };
    }
    const missingSection = Object.keys(previous ?? {}).find(section => isObject(previous[section]) && !isObject(parsed[section]));
    if (missingSection) {
        return { config: null, problem: `the section ${missingSection} is missing` };
    }
    return { config: parsed, problem: null };
}

/**
 * The first key the server cannot live without that [config] does not have, or null. [config] is the new file WITH the
 * environment variables applied: an empty secret in the file is fine when its variable has it. Only the name is ever returned.
 */
export function missingRequiredKey(config: Json): string | null {
    return REQUIRED_PATHS.find(path => {
        const value = valueAt(config, path);
        return value === undefined || value === null || value === "";
    }) ?? null;
}

/** The dotted keys that are different (added, removed or changed). Never their values. */
export function changedKeys(before: unknown, after: unknown, prefix: string = ""): string[] {
    if (isObject(before) && isObject(after)) {
        const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
        return [...keys].sort().flatMap(key => changedKeys(before[key], after[key], prefix ? `${prefix}.${key}` : key));
    }
    return JSON.stringify(before) === JSON.stringify(after) ? [] : [prefix];
}

/** The changed keys that only take effect after a restart. */
export function restartKeysOf(changed: string[], restartKeys: ReadonlyArray<string> = RESTART_KEYS): string[] {
    return changed.filter(key => !LIVE_KEYS.includes(key) &&
        restartKeys.some(restart => key === restart || key.startsWith(`${restart}.`)));
}

/**
 * Makes [target] equal to [source] keeping the objects of [target]: nested objects are updated in
 * place, everything else (texts, numbers, arrays) is replaced, keys that [source] does not have go away.
 */
export function applyInPlace(target: Json, source: Json): void {
    for (const key of Object.keys(target)) {
        if (!(key in source)) delete target[key];
    }
    for (const [key, value] of Object.entries(source)) {
        if (isObject(value) && isObject(target[key])) {
            applyInPlace(target[key], value);
        } else {
            target[key] = value;
        }
    }
}
