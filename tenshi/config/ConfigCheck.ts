import fs from "fs";
import path from "path";
import {
    AI_CHAT_PIECES, AI_FEATURE_PIECES, AI_FREE_PLAN_PAID_MODELS, AI_PLAN_FEATURE_PIECES, AppConfig, ENV_OVERRIDES, ENVIRONMENT_NAME, activeEnvironment, applyEnvOverrides, defaultSearchDirs, environmentConfigFile,
    normalizeConfig, notificationTypesProblems, removedConfigKeysIn, resolveConfigPath, DEV_CONFIG_FILE, PASSWORD_POLICY_LIMITS,
} from "tenshi/config/ConfigManager";
import { loadEnvFile, loadNamedEnvFile } from "tenshi/config/EnvFile";
import { OPTIONAL_SECRETS, REQUIRED_SECRETS, findProductionConfigProblems, readDevelopmentConfig } from "tenshi/config/StartupGuard";
import { moduleRegistry } from "tenshi/modules/ModuleRegistry";
import { credentialRule, superAdminProblems } from "tenshi/helpers/CredentialRules";
import { ConstRegex } from "tenshi/consts/Const";
import { customPasswordRule } from "tenshi/security/PasswordPolicy";
import { blocklistFileProblem } from "tenshi/security/PasswordBlocklist";
import { missingProviderKeys } from "tenshi/payments/PaymentConfig";
import { API_KEY_ID } from "tenshi/utils/apiKeyUtils";
import { findBrandProblems } from "tenshi/services/EmailServices/Layout/EmailBrand";

/**
 * `npm run tenshi config check -- --env=staging`: what a CI/CD pipeline runs before it deploys.
 *
 * It reads the configuration of an environment the way the server does (the file, the .env next to it and the TENSHI_*
 * variables), and says what would stop the server or what is missing: the shape of the file, the keys it does not know,
 * the production start guard, the modules that need another one, and the secrets that are not in the environment.
 * It never touches the database and NEVER prints a value: only names of keys, of variables and of files.
 */

/** What a check found. Every text is made of names, never of values. */
export interface ConfigCheckResult {
    /** The environment that was checked (TENSHI_ENV / --env), or null for the default file */
    environment: string | null;
    /** The name of the file that was read (never its folder), or null when it could not be found */
    file: string | null;
    /** Whether the production start guard was applied */
    production: boolean;
    /** What stops the server (the check fails) */
    problems: string[];
    /** What is odd or missing but does not stop it (it fails only with --strict) */
    warnings: string[];
    /** Facts that help to read the result */
    notes: string[];
}

export interface ConfigCheckOptions {
    /** The environment to check ("staging"); null/undefined = what TENSHI_ENV says, or the default file */
    environment?: string | null;
    /** Apply the production start guard. By default: the environments prod / production, or NODE_ENV=production */
    production?: boolean;
    /** The variables to read (default process.env). They are copied: the real environment is not changed */
    env?: NodeJS.ProcessEnv;
    /** Where the files are searched (default: the working folder and the application folder) */
    searchDirs?: string[];
    /** Read the .env next to the file, as the server does (default true) */
    loadDotEnv?: boolean;
    /** Check this text instead of the one the file has: config set checks what it is about to write */
    content?: string;
}

/** The sections that are plain objects of open keys: what is inside them is not checked key by key. */
const OPEN_SECTIONS: ReadonlyArray<string> = ["MODULES", "FEATURE_FLAGS", "UDC"];

/** Characters of a key worth showing: a key that is not a plain word is not named (it could be anything). */
const PLAIN_KEY = /^[A-Za-z0-9_.-]{1,80}$/;

/** The environment variable that sets [dottedPath], when there is a name for it (names only). */
export function envVariableFor(dottedPath: string): string | null {
    const explicit = ENV_OVERRIDES.find(([, target]) => target === dottedPath);
    if (explicit) return explicit[0];
    let match = /^AI\.PROVIDERS\.([A-Za-z0-9_]+)\.(API_KEY|BASE_URL)$/.exec(dottedPath);
    if (match) return `TENSHI_AI_${match[1].toUpperCase()}_${match[2]}`;
    match = /^OAUTH\.PROVIDERS\.([A-Za-z0-9_]+)\.(CLIENT_ID|CLIENT_SECRET|REDIRECT_URI)$/.exec(dottedPath);
    if (match) return `TENSHI_OAUTH_${match[1].toUpperCase()}_${match[2]}`;
    match = /^PAYMENTS\.PROVIDERS\.([A-Za-z0-9]+)\.([A-Z_]+)$/.exec(dottedPath);
    if (match) return `TENSHI_PAYMENTS_${match[1].toUpperCase()}_${match[2]}`;
    return /^[A-Z0-9_.]+$/.test(dottedPath) ? `TENSHI__${dottedPath.split(".").join("__")}` : null;
}

/** "KEY is empty" -> "KEY is empty (variable TENSHI_X)": the guard names the key, this names the variable that fills it. */
function withVariable(problem: string): string {
    const match = /^([A-Za-z0-9_.]+) (is empty|is a development-only value|still has the value|is shorter)/.exec(problem);
    const variable = match ? envVariableFor(match[1]) : null;
    return variable !== null && !problem.includes("TENSHI_") ? `${problem} (variable ${variable})` : problem;
}

/** The text of a JSON error without the piece of the file the parser quotes (it could hold a secret). */
export function jsonErrorWhere(error: unknown): string {
    const message = error instanceof Error ? error.message : "";
    const where = /\(line (\d+) column (\d+)\)/.exec(message);
    if (where) return ` near line ${where[1]}, column ${where[2]}`;
    const position = /position (\d+)/.exec(message);
    return position ? ` near character ${position[1]}` : "";
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value);

/** The keys of the file that the configuration does not know: sections, then the first level of each closed section. */
function unknownKeys(raw: Record<string, unknown>, known: Record<string, unknown>): { problems: string[]; warnings: string[] } {
    const problems: string[] = [];
    const warnings: string[] = [];
    for (const [section, value] of Object.entries(raw)) {
        if (section === "//" || section.startsWith("_") || section.startsWith("$")) continue;
        if (!(section in known)) {
            problems.push(PLAIN_KEY.test(section) ? `${section} is not a section of the configuration (a typo? see docs CONFIGURATION)` : "the file has a section with a name that is not a plain word");
            continue;
        }
        const defaults = known[section];
        if (isPlainObject(defaults) && !isPlainObject(value)) {
            problems.push(`${section} must be an object`);
        } else if (isPlainObject(defaults) && isPlainObject(value) && !OPEN_SECTIONS.includes(section) && Object.keys(defaults).length > 0) {
            for (const key of Object.keys(value)) {
                if (key === "//" || key.startsWith("_") || key.startsWith("$")) continue;
                if (!(key in defaults)) warnings.push(PLAIN_KEY.test(key) ? `${section}.${key} is not a key the framework reads (a typo?)` : `${section} has a key with a name that is not a plain word`);
            }
        }
    }
    return { problems, warnings };
}

/** What the modules that are on still need from the configuration (names only). */
/** EMAIL.LINKS: the mode and the address of the front end its buttons need. */
export function emailLinkAdvice(config: AppConfig): string[] {
    const advice: string[] = [];
    const links = config.EMAIL?.LINKS;
    if (!links) return advice;
    if (links.MODE === "frontend" && !/^https?:\/\//i.test(String(config.COMPANY?.FRONT_END_HOST ?? ""))) {
        advice.push('EMAIL.LINKS.MODE is "frontend" but COMPANY.FRONT_END_HOST is not an http(s) address: the buttons of the emails will not open (use "backend" without a front end)');
    }
    for (const key of ["CONFIRM_ACCOUNT", "RESET_PASSWORD", "CONFIRM_EMAIL", "UNSUBSCRIBE", "ACCEPT_INVITATION"] as const) {
        if (links.MODE === "frontend" && typeof links[key] === "string" && !String(links[key]).includes("{token}")) {
            advice.push(`EMAIL.LINKS.${key} has no {token}: the link would not carry its token`);
        }
    }
    return advice;
}

function moduleRequirements(config: AppConfig): string[] {
    const warnings: string[] = [];
    const on = (name: string) => moduleRegistry.has(name) && moduleRegistry.enabledIn(config, name);
    if (on("payments")) {
        const providers = Object.entries(config.PAYMENTS?.PROVIDERS ?? {}).filter(([, provider]) => provider?.ENABLED === true);
        if (providers.length === 0) warnings.push("MODULES.payments is on but no provider of PAYMENTS.PROVIDERS is enabled (add the section and ENABLED: true)");
        providers.forEach(([name, provider]) => missingProviderKeys(name, provider).forEach(problem => warnings.push(withVariable(problem))));
        // Tilopay publishes no call that checks a saved card token without charging it (read on 2026-12-07): a free trial that asks for
        // the card first (a trial_setup of amount 0) trusts the token that comes back in the browser
        if (providers.some(([name]) => name.toLowerCase() === "tilopay") && config.PLANS?.TRIAL_PAYMENT_METHOD === "start") {
            warnings.push('PLANS.TRIAL_PAYMENT_METHOD is "start" with Tilopay: Tilopay has no public call to check a card token without charging it, so the test with a card trusts the token that comes back from its page (a forged one only gives a trial whose first charge fails). Ask Tilopay support for a way to check a token, or use "end"');
        }
    }
    if (on("ai")) {
        const provider = String(config.AI?.PROVIDER ?? "").toLowerCase();
        if (provider !== "" && !["ollama", "fake"].includes(provider)) {
            const entry = Object.entries(config.AI?.PROVIDERS ?? {}).find(([name]) => name.toLowerCase() === provider);
            if (!entry || String((entry[1] as any)?.API_KEY ?? "").trim() === "") {
                warnings.push(`AI.PROVIDERS.${provider.toUpperCase()}.API_KEY is empty (variable ${envVariableFor(`AI.PROVIDERS.${provider.toUpperCase()}.API_KEY`)})`);
            }
        }
        // With companies each one writes what it does; without them only this line says it
        const rules = config.AI?.RULES?.DEFAULTS;
        if (config.TENANCY?.MODE !== "multi" && rules?.ONLY_WORK === true && rules.BUSINESS === "") {
            warnings.push("Nobody wrote what your product does: put it in one line in AI.RULES.DEFAULTS.BUSINESS, or the AI only stops the most obvious topics from outside");
        }
    }
    if (on("webhooks") && String(config.WEBHOOKS?.ENCRYPTION_KEY ?? "").trim() === "") {
        warnings.push("WEBHOOKS.ENCRYPTION_KEY is empty (variable TENSHI_WEBHOOKS_ENCRYPTION_KEY)");
    }
    if (on("oauth") && !Object.values(config.OAUTH?.PROVIDERS ?? {}).some(provider => provider?.ENABLED === true)) {
        warnings.push("MODULES.oauth is on but no provider of OAUTH.PROVIDERS is enabled");
    }
    return warnings;
}

/**
 * 3.1.14, the switches of the AI as the file wrote them ([raw] = its section AI) and what they mean once read ([config]):
 * names it does not know, a piece by plan that is off, the pieces of the chat with the chat off. Only warnings: the
 * server starts with what it understood (an unknown name is left out).
 */
export function aiSwitchAdvice(raw: unknown, config: AppConfig): string[] {
    if (config.MODULES?.ai === false) return [];
    const advice: string[] = [];
    const ai = isPlainObject(raw) ? raw : {};
    const pieces = AI_FEATURE_PIECES.map(piece => piece.toUpperCase());
    if (isPlainObject(ai.FEATURES)) {
        for (const [key, value] of Object.entries(ai.FEATURES)) {
            if (key === "//" || key.startsWith("_")) continue;
            if (!pieces.includes(key)) advice.push(PLAIN_KEY.test(key) ? `AI.FEATURES.${key} is not a piece of the AI (${pieces.join(", ")})` : "AI.FEATURES has a key with a name that is not a plain word");
            else if (typeof value !== "boolean") advice.push(`AI.FEATURES.${key} must be true or false`);
        }
    }
    if (Array.isArray(ai.PLAN_FEATURES)) {
        for (const name of ai.PLAN_FEATURES) {
            if (!(AI_PLAN_FEATURE_PIECES as readonly string[]).includes(String(name).trim().toLowerCase())) {
                advice.push(PLAIN_KEY.test(String(name)) ? `AI.PLAN_FEATURES has "${String(name)}", which a plan cannot include (${AI_PLAN_FEATURE_PIECES.join(", ")})` : "AI.PLAN_FEATURES has a name that is not a plain word");
            }
        }
    }
    if (ai.FREE_PLAN_PAID_MODELS !== undefined && !(AI_FREE_PLAN_PAID_MODELS as readonly unknown[]).includes(ai.FREE_PLAN_PAID_MODELS)) {
        advice.push(`AI.FREE_PLAN_PAID_MODELS must be ${AI_FREE_PLAN_PAID_MODELS.map(value => `"${value}"`).join(" or ")}: "packs" is used`);
    }
    const on = (piece: string) => config.AI.FEATURES[piece.toUpperCase() as keyof AppConfig["AI"]["FEATURES"]] !== false;
    for (const piece of config.AI.PLAN_FEATURES) {
        if (!on(piece)) advice.push(`AI.PLAN_FEATURES has "${piece}", which is off (AI.FEATURES): no plan will find it`);
    }
    if (!on("chat")) {
        const inChat = AI_CHAT_PIECES.filter(piece => on(piece));
        if (inChat.length > 0) advice.push(`AI.FEATURES.CHAT is off, so ${inChat.join(", ")} are off too (they live in the chat)`);
    }
    return advice;
}

/**
 * The shape of SERVER.API_KEYS as the file wrote it (names and positions only, never a hash): a list; every entry with an id
 * (letters, digits, . _ -), a name, a hash of 64 hex characters (the SHA-256 of the key) and enabled true or false; no id twice.
 */
export function apiKeyProblems(raw: unknown): string[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) return ["SERVER.API_KEYS must be a list"];
    const problems: string[] = [];
    const ids = new Set<string>();
    raw.forEach((item, index) => {
        const where = `SERVER.API_KEYS[${index}]`;
        if (!isPlainObject(item)) { problems.push(`${where} must be an object { id, name, hash, enabled }`); return; }
        if (typeof item.id !== "string" || !API_KEY_ID.test(item.id)) problems.push(`${where}.id must be letters, digits, dots, dashes or underscores (up to 64)`);
        else if (ids.has(item.id)) problems.push(`${where}.id is repeated`);
        else ids.add(item.id);
        if (typeof item.name !== "string" || item.name.trim() === "") problems.push(`${where}.name is missing`);
        if (typeof item.hash !== "string" || !/^[0-9a-fA-F]{64}$/.test(item.hash)) problems.push(`${where}.hash must be the SHA-256 of the key in 64 hex characters (npm run tenshi apikey create makes it)`);
        if (typeof item.enabled !== "boolean") problems.push(`${where}.enabled must be true or false`);
    });
    return problems;
}

/**
 * The shape of AUTH.PASSWORD_POLICY as the file wrote it (names only, never values): numbers inside their limits, true
 * or false for the switches, a text or null for the file. A wrong value is clamped or defaulted at run time, so it is said here.
 */
export function passwordPolicyProblems(raw: unknown): string[] {
    if (raw === undefined) return [];
    const key = "AUTH.PASSWORD_POLICY";
    if (!isPlainObject(raw)) return [`${key} must be an object`];
    const problems: string[] = [];
    const whole = (name: "MIN_LENGTH" | "MAX_LENGTH") => {
        const [low, high] = PASSWORD_POLICY_LIMITS[name];
        const value = raw[name];
        if (value === undefined) return;
        if (typeof value !== "number" || !Number.isInteger(value) || value < low || value > high) problems.push(`${key}.${name} must be a whole number from ${low} to ${high}`);
    };
    whole("MIN_LENGTH");
    whole("MAX_LENGTH");
    if (typeof raw.MIN_LENGTH === "number" && typeof raw.MAX_LENGTH === "number" && raw.MIN_LENGTH > raw.MAX_LENGTH) problems.push(`${key}.MIN_LENGTH is bigger than MAX_LENGTH`);
    for (const name of ["REQUIRE_LOWERCASE", "REQUIRE_UPPERCASE", "REQUIRE_DIGIT", "REQUIRE_SYMBOL", "BLOCK_PERSONAL_INFO"]) {
        if (raw[name] !== undefined && typeof raw[name] !== "boolean") problems.push(`${key}.${name} must be true or false`);
    }
    if (raw.BLOCKLIST_FILE !== undefined && raw.BLOCKLIST_FILE !== null && (typeof raw.BLOCKLIST_FILE !== "string" || raw.BLOCKLIST_FILE.trim() === "")) {
        problems.push(`${key}.BLOCKLIST_FILE must be the path of a text file, or null`);
    }
    return problems;
}

/** Settings that work but weaken the sign-in: warnings of the check (names only). */
export function authAdvice(config: AppConfig, production: boolean): string[] {
    const warnings: string[] = [];
    if (config.JWT?.REFRESH_TOKEN?.ROTATE !== true) {
        warnings.push("JWT.REFRESH_TOKEN.ROTATE is false: a stolen refresh token keeps working until it expires (true, the default, rotates it and detects reuse)");
    }
    if (production && config.AUTH?.LEGACY_GET_REFRESH === true) {
        warnings.push("AUTH.LEGACY_GET_REFRESH is true: GET /refresh_token/{refreshToken} puts the token in the URL and the access logs (false removes the route; it goes in 3.0)");
    }
    if (production && config.AUTH?.REQUIRE_EMAIL_CONFIRMATION === false) {
        warnings.push("AUTH.REQUIRE_EMAIL_CONFIRMATION is false: a new account is active without proving that its email is its owner's");
    }
    if (config.AUTH?.SESSIONS?.MAX_PER_USER > 0 && config.AUTH.SESSIONS.ON_LIMIT === "refuse_new") {
        warnings.push("AUTH.SESSIONS.ON_LIMIT is \"refuse_new\": a user who lost a device cannot log in until a session is closed (\"close_oldest\" never locks anyone out)");
    }
    return warnings;
}

/** Checks the configuration of an environment. Never throws for a bad configuration: it says what is wrong. */
export function checkConfig(options: ConfigCheckOptions = {}): ConfigCheckResult {
    const env: NodeJS.ProcessEnv = { ...(options.env ?? process.env) };
    const searchDirs = options.searchDirs ?? defaultSearchDirs();
    const result: ConfigCheckResult = { environment: null, file: null, production: false, problems: [], warnings: [], notes: [] };
    const fail = (problem: string): ConfigCheckResult => { result.problems.push(problem); return result; };

    if (options.environment !== undefined && options.environment !== null && options.environment !== "") {
        const wanted = options.environment.trim().toLowerCase();
        if (!ENVIRONMENT_NAME.test(wanted)) return fail("the environment must be a lower case word such as local, dev, staging or prod");
        env.TENSHI_ENV = wanted;
    }
    let environment: string | null;
    try {
        environment = activeEnvironment(env);
    } catch (error) {
        return fail((error as Error).message);
    }
    result.environment = environment;

    const configPath = resolveConfigPath(null, env, searchDirs);
    result.file = path.basename(configPath);
    if (!fs.existsSync(configPath)) {
        const hint = environment !== null && !env.TENSHI_CONFIG ? ` (TENSHI_ENV=${environment} reads ${environmentConfigFile(environment)})` : "";
        return fail(`the configuration file ${result.file} does not exist${hint}`);
    }

    let raw: unknown;
    try {
        raw = JSON.parse(options.content ?? fs.readFileSync(configPath, "utf8"));
    } catch (error) {
        return fail(`${result.file} is not valid JSON${jsonErrorWhere(error)}`);
    }
    if (!isPlainObject(raw)) return fail(`${result.file} must hold one JSON object`);

    // The shape: the sections and the keys the framework knows, and the keys 2.0 removed
    const known = normalizeConfig({}) as unknown as Record<string, unknown>;
    const shape = unknownKeys(raw, known);
    result.problems.push(...shape.problems);
    result.warnings.push(...shape.warnings);
    removedConfigKeysIn(raw).forEach(item => result.warnings.push(`${item.key} was removed: use ${item.replacement}`));
    result.problems.push(...apiKeyProblems(isPlainObject(raw.SERVER) ? raw.SERVER.API_KEYS : undefined));
    if (isPlainObject(raw.MODULES)) {
        for (const [name, value] of Object.entries(raw.MODULES)) {
            if (typeof value !== "boolean") result.problems.push(PLAIN_KEY.test(name) ? `MODULES.${name} must be true or false` : "MODULES has a value that is not true or false");
        }
    }

    // Secrets written in a file that is committed (the local file and the tracked development file may have them)
    const baseName = path.basename(configPath);
    if (baseName !== DEV_CONFIG_FILE && baseName !== environmentConfigFile("local")) {
        for (const key of [...REQUIRED_SECRETS, ...OPTIONAL_SECRETS]) {
            const value = key.split(".").reduce((acc: any, part) => (acc == null ? undefined : acc[part]), raw);
            if (typeof value === "string" && value.trim() !== "") {
                result.warnings.push(`${key} has a value in ${baseName}: it works, but the recommended place is .env or the variable ${envVariableFor(key)}; if you keep it in this file, make sure .gitignore has ${baseName}`);
            }
        }
    }

    // What the server reads: the .env next to the file, the TENSHI_* variables, the defaults
    const readEnvFile = options.loadDotEnv !== false;
    const fromNamedFile = readEnvFile ? loadNamedEnvFile(env) : [];
    if (fromNamedFile.length > 0) result.notes.push(`${fromNamedFile.length} variable(s) were read from the file of TENSHI_ENV_FILE`);
    const fromDotEnv = readEnvFile ? loadEnvFile(path.dirname(configPath), env) : [];
    if (fromDotEnv.length > 0) result.notes.push(`${fromDotEnv.length} variable(s) were read from .env`);
    let config: AppConfig;
    try {
        const applied = applyEnvOverrides(raw, env);
        if (applied.length > 0) result.notes.push(`${applied.length} value(s) come from environment variables`);
        config = normalizeConfig(JSON.parse(JSON.stringify(raw)));
    } catch (error) {
        return fail(`the environment variables cannot be applied: ${(error as Error).message}`);
    }

    // The modules: what each one that is on needs from the others and from the configuration
    if (moduleRegistry.size() === 0) {
        result.notes.push("the modules of the application are not loaded: dependencies between modules were not checked");
    } else {
        result.problems.push(...moduleRegistry.problems(config));
        result.warnings.push(...moduleRegistry.warnings(config));
        result.warnings.push(...moduleRequirements(config));
    }
    result.warnings.push(...aiSwitchAdvice(isPlainObject(raw) ? raw.AI : undefined, config));
    if (config.MODULES?.ai !== false && config.AI.FEATURES.SEARCH && config.MODULES?.embeddings !== true) {
        result.notes.push("the AI search works by words: the search by meaning needs the module embeddings");
    }

    // The production start guard: the same rules the server applies when NODE_ENV=production
    const production = options.production ?? (environment === "prod" || environment === "production" || env.NODE_ENV === "production");
    result.production = production;
    result.warnings.push(...authAdvice(config, production));
    if (production && config.AUTH.PASSWORD_POLICY.MIN_LENGTH < 12) {
        result.warnings.push("AUTH.PASSWORD_POLICY.MIN_LENGTH is below 12: NIST SP 800-63B asks for 8 with a second factor and 15 without one (longer is better than more rules)");
    }
    result.problems.push(...passwordPolicyProblems(isPlainObject(raw) && isPlainObject(raw.AUTH) ? raw.AUTH.PASSWORD_POLICY : undefined));
    // The look of the emails (colors, contrast) and where their buttons lead
    result.problems.push(...findBrandProblems(config));
    result.problems.push(...notificationTypesProblems(isPlainObject(raw) ? raw.NOTIFICATIONS : undefined));
    result.warnings.push(...emailLinkAdvice(config));
    const blocklistProblem = blocklistFileProblem(config);
    if (blocklistProblem !== null) result.problems.push(blocklistProblem);
    if (customPasswordRule(credentialRule(ConstRegex.PASSWORD_REQUIRED_REGEX, config)) !== null) {
        result.warnings.push("regex.json has its own PASSWORD_REQUIRED_REGEX: it is applied as one more rule (custom_rule); the place for the password rules is AUTH.PASSWORD_POLICY");
    }
    if (production) {
        findProductionConfigProblems(config, readDevelopmentConfig(searchDirs), configPath).forEach(problem => result.problems.push(withVariable(problem)));
    } else {
        // Without the production guard, the administrator is still checked: it is created by setup with these values
        superAdminProblems(config).forEach(problem => result.problems.push(withVariable(problem)));
        result.notes.push("the production start guard was not applied (use --production, or --env=prod, or NODE_ENV=production)");
        REQUIRED_SECRETS.filter(key => key !== "DB.PASSWORD").forEach(key => {
            const value = key.split(".").reduce((acc: any, part) => (acc == null ? undefined : acc[part]), config);
            if (typeof value !== "string" || value.trim() === "") result.warnings.push(withVariable(`${key} is empty`));
        });
    }
    result.notes.push("the tables of a module are made by npm run setup (this check does not open the database)");
    return result;
}

/** The lines the command prints (names only). */
export function formatCheckResult(result: ConfigCheckResult, strict: boolean = false): string[] {
    const lines: string[] = [];
    const where = result.environment !== null ? `environment ${result.environment}` : "default environment";
    lines.push(`Tenshi config check: ${where}, file ${result.file ?? "(none)"}${result.production ? ", production rules" : ""}`);
    result.problems.forEach(problem => lines.push(`  PROBLEM  ${problem}`));
    result.warnings.forEach(warning => lines.push(`  ${strict ? "PROBLEM" : "warning"}  ${warning}`));
    result.notes.forEach(note => lines.push(`  note     ${note}`));
    const failed = result.problems.length + (strict ? result.warnings.length : 0);
    lines.push(failed === 0
        ? `OK: ${result.warnings.length} warning(s), no problems.`
        : `FAILED: ${failed} problem(s)${strict ? "" : `, ${result.warnings.length} warning(s)`}.`);
    return lines;
}

/** Whether the check passes (with [strict], warnings count as problems). */
export function checkPasses(result: ConfigCheckResult, strict: boolean = false): boolean {
    return result.problems.length === 0 && (!strict || result.warnings.length === 0);
}
