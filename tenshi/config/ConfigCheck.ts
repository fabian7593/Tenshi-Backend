import fs from "fs";
import path from "path";
import {
    AppConfig, ENV_OVERRIDES, ENVIRONMENT_NAME, activeEnvironment, applyEnvOverrides, defaultSearchDirs, environmentConfigFile,
    normalizeConfig, removedConfigKeysIn, resolveConfigPath, DEV_CONFIG_FILE,
} from "tenshi/config/ConfigManager";
import { loadEnvFile } from "tenshi/config/EnvFile";
import { OPTIONAL_SECRETS, REQUIRED_SECRETS, findProductionConfigProblems, readDevelopmentConfig } from "tenshi/config/StartupGuard";
import { moduleRegistry } from "tenshi/modules/ModuleRegistry";
import { missingProviderKeys } from "tenshi/payments/PaymentConfig";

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
function moduleRequirements(config: AppConfig): string[] {
    const warnings: string[] = [];
    const on = (name: string) => moduleRegistry.has(name) && moduleRegistry.enabledIn(config, name);
    if (on("payments")) {
        const providers = Object.entries(config.PAYMENTS?.PROVIDERS ?? {}).filter(([, provider]) => provider?.ENABLED === true);
        if (providers.length === 0) warnings.push("MODULES.payments is on but no provider of PAYMENTS.PROVIDERS is enabled (add the section and ENABLED: true)");
        providers.forEach(([name, provider]) => missingProviderKeys(name, provider).forEach(problem => warnings.push(withVariable(problem))));
    }
    if (on("ai")) {
        const provider = String(config.AI?.PROVIDER ?? "").toLowerCase();
        if (provider !== "" && !["ollama", "fake"].includes(provider)) {
            const entry = Object.entries(config.AI?.PROVIDERS ?? {}).find(([name]) => name.toLowerCase() === provider);
            if (!entry || String((entry[1] as any)?.API_KEY ?? "").trim() === "") {
                warnings.push(`AI.PROVIDERS.${provider.toUpperCase()}.API_KEY is empty (variable ${envVariableFor(`AI.PROVIDERS.${provider.toUpperCase()}.API_KEY`)})`);
            }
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
        raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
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

    // The production start guard: the same rules the server applies when NODE_ENV=production
    const production = options.production ?? (environment === "prod" || environment === "production" || env.NODE_ENV === "production");
    result.production = production;
    if (production) {
        findProductionConfigProblems(config, readDevelopmentConfig(searchDirs), configPath).forEach(problem => result.problems.push(withVariable(problem)));
    } else {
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
