import fs from "fs";
import path from "path";
import { isDeepStrictEqual } from "util";
import {
    AppConfig, ENVIRONMENT_NAME, defaultSearchDirs, environmentConfigFile, getAtPath, normalizeConfig, resolveConfigPath, setAtPath,
} from "tenshi/config/ConfigManager";
import { ConfigCheckResult, checkConfig, envVariableFor, jsonErrorWhere } from "tenshi/config/ConfigCheck";
import { restartKeysOf } from "tenshi/config/ConfigReload";
import { loadEnvFile, loadNamedEnvFile } from "tenshi/config/EnvFile";
import { backupFile, configText } from "tenshi/config/ConfigFile";
import { isSecretPath, isSecretValue, secretKeyIn } from "tenshi/config/SecretNames";
import { PAYMENT_PROVIDER_NAMES } from "tenshi/payments/PaymentConfig";
import { moduleRegistry } from "tenshi/modules/ModuleRegistry";

/*
    Reads and writes keys of tenshi-config.<environment>.json for npm run tenshi config get / set. A person or a skill says
    TENANCY.SEATS=false; this file decides whether the server would take it, and writes it.

        setConfigValues({ environment: "staging", assignments: ["PLANS.GRACE_DAYS=5"], dryRun: true })
            1. the name: a key the configuration knows, and never one that holds a secret (SecretNames.ts, isSecretKey)
            2. the value: of the type the key has (true/false, a number, a text, a list "en,es", JSON for a group)
            3. the schema of the start: the new configuration is normalized like the server does and the value must come back the same.
               A value the server would change in silence (PLANS.GRACE_DAYS=abc is read as 3) is refused and says what it would read
            4. the rules of the start: the same checks as config check, before and after. A NEW problem refuses the change; one that
               was there already does not (it has nothing to do with this change)
            5. a copy of the old file (.bak-<time>) and the new file

    Nothing here prints: ConfigCommand.ts does. A value is shown only for the keys that were asked for, and those are never secrets.
*/

/** One key that changes. */
export interface ConfigChange {
    key: string;
    /** What the server reads today (the default when the file does not have the key) */
    before: unknown;
    /** Whether [before] comes from the defaults and not from the file */
    beforeIsDefault: boolean;
    after: unknown;
    /** Whether the server must start again to read it */
    restart: boolean;
}

/** What config set did, or would do. */
export interface ConfigSetResult {
    /** The name of the file, never its folder */
    file: string;
    changes: ConfigChange[];
    /** The keys that already had that value */
    unchanged: string[];
    /** New warnings of the check, and the variables of the environment that win over the file */
    warnings: string[];
    /** The name of the copy of the old file; null when nothing was written */
    backup: string | null;
    written: boolean;
}

/** One value that config get shows. */
export interface ConfigValue {
    key: string;
    value: unknown;
    /** It comes from the defaults, not from the file */
    isDefault: boolean;
    /** The variable of the environment that wins over the file, or null */
    variable: string | null;
}

export interface ConfigKeyOptions {
    /** "staging" = tenshi-config.staging.json; null = what TENSHI_ENV says, or the default file */
    environment?: string | null;
    env?: NodeJS.ProcessEnv;
    searchDirs?: string[];
}

/** The change was refused: one line for each reason. Nothing was written. */
export class ConfigWriteError extends Error {
    constructor(readonly problems: string[]) {
        super(problems.join("\n"));
        this.name = "ConfigWriteError";
    }
}

const TEXT = "", NUMBER = 0, SWITCH = true, LIST: string[] = [];

/**
 * The groups with open names, and the type of what goes in them (an example value): the defaults cannot say it, because a small file has
 * no entry there. A key of a closed group takes its type from the defaults.
 */
const OPEN_KEYS: ReadonlyArray<{ pattern: RegExp; example: unknown }> = [
    { pattern: /^PLANS\.MIN_PRORATED_CHARGE\.([A-Z]{3}|DEFAULT)$/, example: NUMBER },
    { pattern: /^PAYMENTS\.RECEIPTS\.FONTS\.[A-Za-z-]+$/, example: TEXT },
    { pattern: new RegExp(`^PAYMENTS\\.PROVIDERS\\.(${PAYMENT_PROVIDER_NAMES.join("|").toUpperCase()})\\.ENABLED$`), example: SWITCH },
    { pattern: /^PAYMENTS\.PROVIDERS\.FAKE\.CHECKOUT_URL$/, example: TEXT },
    { pattern: /^PAYMENTS\.PROVIDERS\.STRIPE\.(PUBLISHABLE_KEY|API_URL|API_VERSION)$/, example: TEXT },
    { pattern: /^PAYMENTS\.PROVIDERS\.STRIPE\.WEBHOOK_TOLERANCE_SECONDS$/, example: NUMBER },
    { pattern: /^PAYMENTS\.PROVIDERS\.STRIPE\.WALLETS$/, example: SWITCH },
    { pattern: /^PAYMENTS\.PROVIDERS\.PAYPAL\.(RENEWAL|MODE|CLIENT_ID|WEBHOOK_ID|API_URL|BRAND_NAME)$/, example: TEXT },
    { pattern: /^PAYMENTS\.PROVIDERS\.TILOPAY\.(API_USER|API_URL|PLATFORM|BILL_TO_[A-Z0-9_]+)$/, example: TEXT },
    { pattern: /^PAYMENTS\.PROVIDERS\.MANUAL\.METHODS\.[A-Z0-9_]+\.ENABLED$/, example: SWITCH },
    { pattern: /^PAYMENTS\.PROVIDERS\.MANUAL\.METHODS\.[A-Z0-9_]+\.[A-Z0-9_]+$/, example: TEXT },
    { pattern: /^OAUTH\.PROVIDERS\.[A-Z][A-Z0-9_]*\.(ENABLED|PKCE)$/, example: SWITCH },
    { pattern: /^OAUTH\.PROVIDERS\.[A-Z][A-Z0-9_]*\.(CLIENT_ID|REDIRECT_URI|ISSUER|AUTHORIZATION_URL|TOKEN_URL|JWKS_URL|API_URL)$/, example: TEXT },
    { pattern: /^OAUTH\.PROVIDERS\.[A-Z][A-Z0-9_]*\.SCOPES$/, example: LIST },
    { pattern: /^AI\.PROVIDERS\.[A-Za-z][A-Za-z0-9_-]*\.BASE_URL$/, example: TEXT },
];

/** The shape of a key: words joined by dots. */
const KEY = /^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9][A-Za-z0-9_-]*)*$/;

const isGroup = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** A copy that shares nothing with [value]. */
const copyOf = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** A value as the command shows it: a text between quotes, the rest as JSON. */
export const shownValue = (value: unknown): string => value === undefined ? "(not set)" : JSON.stringify(value);

/** The file that is read and written, with what it has. */
interface OpenedFile {
    path: string;
    name: string;
    text: string;
    raw: Record<string, unknown>;
    /** What the server reads from it, with every default */
    read: AppConfig;
    env: NodeJS.ProcessEnv;
}

function openFile(options: ConfigKeyOptions): OpenedFile {
    const env: NodeJS.ProcessEnv = { ...(options.env ?? process.env) };
    const wanted = (options.environment ?? "").trim().toLowerCase();
    if (wanted !== "") {
        if (!ENVIRONMENT_NAME.test(wanted)) throw new ConfigWriteError(["The environment must be a lower case word such as local, dev, staging or prod"]);
        env.TENSHI_ENV = wanted;
    }
    const file = resolveConfigPath(null, env, options.searchDirs ?? defaultSearchDirs());
    const name = path.basename(file);
    if (!fs.existsSync(file)) {
        const hint = wanted !== "" && !env.TENSHI_CONFIG ? ` (--env=${wanted} uses ${environmentConfigFile(wanted)}; npm run tenshi init writes one for each environment)` : "";
        throw new ConfigWriteError([`The configuration file ${name} does not exist${hint}`]);
    }
    const text = fs.readFileSync(file, "utf8");
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch (error) {
        throw new ConfigWriteError([`${name} is not valid JSON${jsonErrorWhere(error)}: fix it first`]);
    }
    if (!isGroup(raw)) throw new ConfigWriteError([`${name} must hold one JSON object`]);
    loadNamedEnvFile(env);
    loadEnvFile(path.dirname(file), env);
    return { path: file, name, text, raw, read: normalizeConfig(copyOf(raw)), env };
}

/**
 * Whether [key] holds a secret: by its name, unless Tenshi reads it as a number or a switch (AUTH.PASSWORD_POLICY.MIN_LENGTH). The type is
 * the one of the defaults, never the one of the file: a password somebody wrote as a number is still a password.
 */
function isSecretKey(key: string): boolean {
    return isSecretPath(key) && !["number", "boolean"].includes(typeof getAtPath(normalizeConfig({}), key));
}

/** The names a group has, for a message: "MODE, SEATS, ..." without the ones that hold a secret. */
function namesIn(file: OpenedFile, key: string): string {
    const group = key === "" ? file.read : getAtPath(file.read, key);
    return isGroup(group) ? Object.keys(group).filter(name => !isSecretKey(key === "" ? name : `${key}.${name}`)).sort().join(", ") : "";
}

/** Why [key] cannot be read or written with these commands, or null. A group can be read: the secrets inside it are left out (leavesOf). */
function keyProblem(file: OpenedFile, key: string, reading = false): string | null {
    if (!KEY.test(key) || /(^|\.)(__proto__|constructor|prototype)(\.|$)/.test(key)) {
        return "A key is written with dots, like TENANCY.SEATS";
    }
    if (isSecretKey(key) && !(reading && leavesOf(key, getAtPath(file.read, key)).length > 0)) {
        const variable = envVariableFor(key);
        return `${key} looks like a secret: this command never reads or writes one. Write it yourself in .env${variable !== null ? ` (${variable}=...)` : ""}`;
    }
    if (exampleOf(file, key) !== undefined) return null;
    const parent = key.split(".").slice(0, -1).join(".");
    const names = namesIn(file, parent);
    return `${key} is not a key of the configuration${names !== "" ? `; ${parent === "" ? "the sections are" : `${parent} has`}: ${names}` : ""}`;
}

/** A value with the type [key] has: what the server reads today, or the example of an open group. undefined: the key does not exist. */
function exampleOf(file: OpenedFile, key: string): unknown {
    const now = getAtPath(file.read, key);
    if (now !== undefined) return now;
    const modules = /^MODULES\.([a-z][A-Za-z0-9_-]*)$/.exec(key);
    if (modules) return moduleRegistry.size() === 0 || moduleRegistry.has(modules[1]) ? SWITCH : undefined;
    return OPEN_KEYS.find(open => open.pattern.test(key))?.example;
}

/** [text] as a value of the type of [example]. Throws ConfigWriteError when it is not one. */
export function typedValue(key: string, text: string, example: unknown): unknown {
    const refuse = (what: string) => new ConfigWriteError([`${key} must be ${what}`]);
    if (typeof example === "boolean") {
        if (/^(true|yes|on|1)$/i.test(text)) return true;
        if (/^(false|no|off|0)$/i.test(text)) return false;
        throw refuse("true or false");
    }
    if (typeof example === "number") {
        if (text.trim() === "" || !Number.isFinite(Number(text))) throw refuse("a number");
        return Number(text);
    }
    if (Array.isArray(example)) return listValue(key, text, example);
    if (isGroup(example)) {
        const group = parsedJson(text);
        if (!isGroup(group)) throw refuse(`a JSON object, or set one of its keys (${key}.${Object.keys(example)[0] ?? "<name>"}=...)`);
        return group;
    }
    // null: a key that may be empty. The word null empties it, anything else is a text
    return example === null && text === "null" ? null : text;
}

/** "en,es" or ["en","es"] as a list; numbers when the key holds numbers. */
function listValue(key: string, text: string, example: unknown[]): unknown[] {
    if (text.trim().startsWith("[")) {
        const list = parsedJson(text);
        if (!Array.isArray(list)) throw new ConfigWriteError([`${key} must be a list: a,b,c or a JSON list`]);
        return list;
    }
    const items = text.split(",").map(item => item.trim()).filter(item => item !== "");
    return example.length > 0 && example.every(item => typeof item === "number") ? items.map(Number) : items;
}

function parsedJson(text: string): unknown {
    try { return JSON.parse(text); } catch { return undefined; }
}

/** The variable of the environment (or of .env) that sets [key] and wins over the file, or null. Only its name. */
function winningVariable(file: OpenedFile, key: string): string | null {
    const names = [envVariableFor(key), `TENSHI__${key.split(".").join("__")}`];
    return names.find(name => name !== null && (file.env[name] ?? "").trim() !== "") ?? null;
}

/** "KEY=value" as its two parts. The value may have more "=" signs. */
function parseAssignment(text: string): { key: string; value: string } {
    const at = text.indexOf("=");
    if (at < 1) throw new ConfigWriteError([`Write each change as KEY=value, like TENANCY.SEATS=false`]);
    return { key: text.slice(0, at).trim(), value: text.slice(at + 1) };
}

/** Why the value itself cannot be written or shown: a group with a secret inside, or a text that is one. */
function valueProblem(key: string, value: unknown): string | null {
    const inside = secretKeyIn(value, key);
    if (inside !== null) return `${inside} looks like a secret: this command never writes one. Write it yourself in .env`;
    if (isSecretValue(value)) return `${key}: that value is a secret (a secret key of a provider, or an address with a password inside). Write it yourself in .env`;
    return null;
}

/** The problems and warnings [after] has and [before] did not. */
function newFindings(before: ConfigCheckResult, after: ConfigCheckResult): { problems: string[]; warnings: string[] } {
    return {
        problems: after.problems.filter(problem => !before.problems.includes(problem)),
        warnings: after.warnings.filter(warning => !before.warnings.includes(warning)),
    };
}

/** Checks and writes [assignments] ("KEY=value") in the file of the environment. Every reason to refuse is in one ConfigWriteError. */
export function setConfigValues(options: ConfigKeyOptions & { assignments: string[]; dryRun?: boolean; now?: Date }): ConfigSetResult {
    const file = openFile(options);
    const wanted = new Map<string, unknown>();
    const problems: string[] = [];
    for (const assignment of options.assignments) {
        try {
            const { key, value } = parseAssignment(assignment);
            const refused = keyProblem(file, key);
            if (refused !== null) throw new ConfigWriteError([refused]);
            const typed = typedValue(key, value, exampleOf(file, key));
            const secret = valueProblem(key, typed);
            if (secret !== null) throw new ConfigWriteError([secret]);
            wanted.set(key, typed);
        } catch (error) {
            if (!(error instanceof ConfigWriteError)) throw error;
            problems.push(...error.problems);
        }
    }
    if (problems.length > 0) throw new ConfigWriteError(problems);

    const candidate = copyOf(file.raw);
    wanted.forEach((value, key) => setAtPath(candidate, key, value));
    const read = normalizeConfig(copyOf(candidate));
    wanted.forEach((value, key) => {
        const kept = getAtPath(read, key);
        if (!isDeepStrictEqual(kept, value)) problems.push(`${key}=${shownValue(value)} is not a value the server takes: it would read ${shownValue(kept)}`);
    });
    if (problems.length > 0) throw new ConfigWriteError(problems);

    const text = configText(candidate, file.text);
    const check = (content: string) => checkConfig({ environment: options.environment, env: options.env, searchDirs: options.searchDirs, content });
    const found = newFindings(check(file.text), check(text));
    if (found.problems.length > 0) throw new ConfigWriteError(found.problems);

    const changed = [...wanted.entries()].filter(([key, value]) => !isDeepStrictEqual(getAtPath(file.raw, key), value));
    const result: ConfigSetResult = {
        file: file.name,
        changes: changed.map(([key, after]) => ({
            key, after, before: getAtPath(file.read, key), beforeIsDefault: getAtPath(file.raw, key) === undefined, restart: restartKeysOf([key]).length > 0,
        })),
        unchanged: [...wanted.keys()].filter(key => !changed.some(([name]) => name === key)),
        warnings: [...found.warnings, ...overriddenWarnings(file, [...wanted.keys()])],
        backup: null,
        written: false,
    };
    if (options.dryRun === true || changed.length === 0) return result;
    result.backup = path.basename(backupFile(file.path, options.now ?? new Date()));
    fs.writeFileSync(file.path, text, "utf8");
    return { ...result, written: true };
}

/** The keys that a variable of the environment sets: what is written in the file is not what the server reads. */
function overriddenWarnings(file: OpenedFile, keys: string[]): string[] {
    return keys.flatMap(key => {
        const variable = winningVariable(file, key);
        return variable === null ? [] : [`${key}: the variable ${variable} is set and wins over the file`];
    });
}

/** The values of [keys]. A group gives each of its keys, without the ones that hold a secret. */
export function readConfigValues(options: ConfigKeyOptions & { keys: string[] }): ConfigValue[] {
    const file = openFile(options);
    const problems = options.keys.map(key => keyProblem(file, key, true)).filter((problem): problem is string => problem !== null);
    if (problems.length > 0) throw new ConfigWriteError(problems);
    return options.keys.flatMap(key => leavesOf(key, getAtPath(file.read, key))).map(({ key, value }) => ({
        key, value: valueProblem(key, value) === null ? value : "(it holds a secret: not shown)", isDefault: getAtPath(file.raw, key) === undefined, variable: winningVariable(file, key),
    }));
}

/** [value] as its final keys: a group is opened, a list is one value. The keys that hold a secret are left out. */
function leavesOf(key: string, value: unknown): Array<{ key: string; value: unknown }> {
    if (!isGroup(value) || Object.keys(value).length === 0) return isSecretKey(key) ? [] : [{ key, value }];
    return Object.entries(value).filter(([name]) => !name.startsWith("_") && name !== "//").flatMap(([name, inner]) => leavesOf(`${key}.${name}`, inner));
}
