import fs from 'fs';
import path from 'path';
import { AppConfig, DEV_CONFIG_FILE, defaultSearchDirs } from 'tenshi/config/ConfigManager';
import { PROVIDER_SECRET_KEYS, missingProviderKeys } from 'tenshi/payments/PaymentConfig';
import { isModuleEnabledIn } from "tenshi/modules/ModuleRegistry";
import { superAdminProblems } from "tenshi/helpers/CredentialRules";
import { blocklistFileProblem } from "tenshi/security/PasswordBlocklist";
import { registeredOAuthProviders, oauthSettingsKey } from "tenshi/oauth/OAuthProviderRegistry";

/**
 * Production startup guard.
 *
 * The tracked tenshi-config.json only holds development values: anybody can read them on GitHub.
 * When NODE_ENV=production the server refuses to start if a secret is still empty, still has one
 * of those development values, or is marked as development-only. Only the names of the keys are
 * reported, never their values.
 */

/** Secrets that must always be set in production. */
export const REQUIRED_SECRETS: ReadonlyArray<string> = Object.freeze([
    "JWT.MAIN_TOKEN.SECRET_KEY",
    "JWT.REFRESH_TOKEN.SECRET_KEY",
    "JWT.FORGOT_PASS_TOKEN.SECRET_KEY",
    "JWT.REGISTER_TOKEN.SECRET_KEY",
    "SERVER.SECRET_API_KEY",
    "SUPER_ADMIN.PASSWORD",
    "DB.PASSWORD",
]);

/** Secrets of optional integrations (email, S3): may be empty, but never a development value. */
export const OPTIONAL_SECRETS: ReadonlyArray<string> = Object.freeze([
    "EMAIL.AUTH_PASSWORD",
    "EMAIL.BREVO_API_KEY",
    "EMAIL.RESEND_API_KEY",
    "EMAIL.RESEND_WEBHOOK_SECRET",
    "FILE_STORAGE.AWS.ACCESS_KEY",
    "FILE_STORAGE.AWS.SECRET_ACCESS_KEY",
    "SERVER.TRUSTED_CLIENT_IP.PROXY_KEY",
    // Encrypts the TOTP secrets of 2FA: empty = 2FA cannot be set up (the routes say so)
    "TWO_FACTOR.ENCRYPTION_KEY",
    // Encrypts the signing secrets of the webhook endpoints
    "WEBHOOKS.ENCRYPTION_KEY",
    // Encrypts the credentials of the external MCP servers (empty = a server cannot have credentials)
    "MCP.ENCRYPTION_KEY",
]);

/** Keys that are encryption keys: at least MIN_SECRET_LENGTH characters. */
const ENCRYPTION_KEYS: ReadonlyArray<string> = Object.freeze(["TWO_FACTOR.ENCRYPTION_KEY", "WEBHOOKS.ENCRYPTION_KEY", "MCP.ENCRYPTION_KEY"]);

/** The JWT secrets must be distinct: a token of one kind must never verify as another kind. */
const JWT_SECRETS: ReadonlyArray<string> = REQUIRED_SECRETS.filter(key => key.startsWith("JWT."));

/** Minimum length of a JWT secret / API key in production. */
export const MIN_SECRET_LENGTH = 32;

/** Development secrets of the tracked config start with this marker ("dev-only-...", "DevOnly..."). */
const DEV_MARKER = /^dev[-_]?only/i;

function valueAt(source: any, dottedPath: string): unknown {
    return dottedPath.split(".").reduce((acc: any, key) => (acc == null ? undefined : acc[key]), source);
}

/** Reads the tracked development config, if it can be found, to compare against it. */
export function readDevelopmentConfig(searchDirs: string[] = defaultSearchDirs()): any | null {
    for (const dir of searchDirs) {
        const candidate = path.join(dir, DEV_CONFIG_FILE);
        if (fs.existsSync(candidate)) {
            try {
                return JSON.parse(fs.readFileSync(candidate, "utf-8"));
            } catch {
                return null;
            }
        }
    }
    return null;
}

/**
 * Lists the problems of a production configuration (key names only).
 *
 * @param config - The configuration that is going to be used
 * @param devConfig - The tracked development configuration (null when it is not available)
 * @param configPath - The file the configuration came from (it must not be the development file)
 */
export function findProductionConfigProblems(config: AppConfig, devConfig: any | null, configPath: string | null = null): string[] {
    const problems: string[] = [];

    if (configPath && path.basename(configPath) === DEV_CONFIG_FILE) {
        problems.push(`the configuration file is the development one (${DEV_CONFIG_FILE}); use the file of the environment (tenshi-config.prod.json, or TENSHI_ENV=<environment>) or TENSHI_CONFIG`);
    }

    const checkSecret = (key: string, required: boolean) => {
        const value = valueAt(config, key);
        const text = value === undefined || value === null ? "" : String(value);

        if (text.trim() === "") {
            if (required) problems.push(`${key} is empty`);
            return;
        }
        if (DEV_MARKER.test(text)) {
            problems.push(`${key} is a development-only value`);
            return;
        }
        if (devConfig) {
            const devValue = valueAt(devConfig, key);
            if (typeof devValue === "string" && devValue !== "" && devValue === text) {
                problems.push(`${key} still has the value of the tracked ${DEV_CONFIG_FILE}`);
                return;
            }
        }
        if ((key.startsWith("JWT.") || key === "SERVER.SECRET_API_KEY" || ENCRYPTION_KEYS.includes(key)) &&
            text.length < MIN_SECRET_LENGTH) {
            problems.push(`${key} is shorter than ${MIN_SECRET_LENGTH} characters`);
        }
    };

    // The outbox saves every email (with its activation and reset links) in a folder: development only
    if (config.EMAIL?.PROVIDER === "outbox") {
        problems.push("EMAIL.PROVIDER is \"outbox\", the development provider that saves the emails in a folder instead of sending them (use smtp, resend or brevo)");
    }

    // The first administrator is created with these two: an email or a password that the rules refuse could not log in
    problems.push(...superAdminProblems(config));
    // A password blocklist that is set but cannot be read would leave the server without it: it does not start
    const blocklistProblem = blocklistFileProblem(config);
    if (blocklistProblem !== null) problems.push(blocklistProblem);

    // SERVER.API_KEYS can replace SERVER.SECRET_API_KEY: one enabled key is enough (the main one is still checked when it is set)
    const hasApiKeys = (config.SERVER?.API_KEYS ?? []).some(entry => entry.enabled === true);
    REQUIRED_SECRETS.forEach(key => checkSecret(key, !(key === "SERVER.SECRET_API_KEY" && hasApiKeys)));
    OPTIONAL_SECRETS.forEach(key => checkSecret(key, false));
    // The keys of the AI providers (AI.PROVIDERS.<NAME>.API_KEY): optional, never a development value
    Object.keys(config.AI?.PROVIDERS ?? {}).forEach(name => checkSecret(`AI.PROVIDERS.${name}.API_KEY`, false));

    // The client secrets of the login providers (OAUTH.PROVIDERS.<NAME>.CLIENT_SECRET): never a development value
    Object.keys(config.OAUTH?.PROVIDERS ?? {}).forEach(name => checkSecret(`OAUTH.PROVIDERS.${name}.CLIENT_SECRET`, false));
    problems.push(...oauthProblems(config));

    // The keys of the payment providers (PAYMENTS.PROVIDERS.<NAME>.SECRET_KEY, WEBHOOK_SECRET...): never a development value
    Object.keys(config.PAYMENTS?.PROVIDERS ?? {}).forEach(name =>
        PROVIDER_SECRET_KEYS.forEach(key => checkSecret(`PAYMENTS.PROVIDERS.${name}.${key}`, false)));
    problems.push(...paymentProblems(config));
    if (config.PAYMENTS?.ALLOW_TEST_MODE !== true) {
        problems.push(...paymentTestModeFindings(config));
    }
    if (isModuleEnabledIn(config, "webhooks") && String(config.WEBHOOKS.ENCRYPTION_KEY ?? "").trim() === "") {
        problems.push("MODULES.webhooks is true but WEBHOOKS.ENCRYPTION_KEY is empty (set TENSHI_WEBHOOKS_ENCRYPTION_KEY)");
    }

    // 2FA required for some roles needs the key that encrypts the secrets
    if ((config.TWO_FACTOR?.REQUIRED_ROLES ?? []).length > 0 && String(config.TWO_FACTOR?.ENCRYPTION_KEY ?? "").trim() === "") {
        problems.push("TWO_FACTOR.REQUIRED_ROLES is set but TWO_FACTOR.ENCRYPTION_KEY is empty");
    }

    // The fake AI provider answers canned texts: it is for tests, never for real users
    if (isModuleEnabledIn(config, "ai")) {
        const providers = [config.AI.PROVIDER, ...Object.values(config.AI.PROFILES ?? {}).map(profile => profile?.PROVIDER)];
        if (providers.some(provider => String(provider ?? "").toLowerCase() === "fake")) {
            problems.push("AI.PROVIDER (or a profile of AI.PROFILES) is \"fake\", the test provider");
        }
    }
    // The fake embeddings only share words, they understand nothing (tests only)
    if (isModuleEnabledIn(config, "embeddings") && config.EMBEDDINGS?.PROVIDER === "fake") {
        problems.push("EMBEDDINGS.PROVIDER is \"fake\", the test provider of the embeddings");
    }

    const jwtValues = JWT_SECRETS.map(key => String(valueAt(config, key) ?? ""));
    if (new Set(jwtValues.filter(v => v !== "")).size !== jwtValues.filter(v => v !== "").length) {
        problems.push("the JWT secrets are not all different");
    }

    if (config.SERVER?.IS_DEBUGGING === true) {
        problems.push("SERVER.IS_DEBUGGING is true");
    }

    // synchronize can drop columns: production schemas come from the migrations
    if (config.DB?.SYNCHRONIZE === true) {
        problems.push("DB.SYNCHRONIZE is true (use the migrations in production)");
    }

    // A trusted proxy without a strong key would let anyone choose their IP
    if (config.SERVER?.TRUSTED_CLIENT_IP?.ENABLED === true && String(config.SERVER.TRUSTED_CLIENT_IP.PROXY_KEY ?? "").length < MIN_SECRET_LENGTH) {
        problems.push(`SERVER.TRUSTED_CLIENT_IP.PROXY_KEY is shorter than ${MIN_SECRET_LENGTH} characters`);
    }

    (config.SERVER?.SCOPED_API_KEYS ?? []).forEach((scoped, index) => {
        const key = String(scoped?.KEY ?? "");
        if (key.length < MIN_SECRET_LENGTH || DEV_MARKER.test(key)) {
            problems.push(`SERVER.SCOPED_API_KEYS[${index}].KEY is shorter than ${MIN_SECRET_LENGTH} characters or a development value`);
        }
        if (key !== "" && key === String(config.SERVER.SECRET_API_KEY ?? "")) {
            problems.push(`SERVER.SCOPED_API_KEYS[${index}].KEY is the same as SERVER.SECRET_API_KEY`);
        }
    });

    return problems;
}

/** Whether [url] is an https address. */
function isHttps(url: string): boolean {
    try {
        return new URL(url).protocol === "https:";
    } catch {
        return false;
    }
}

/**
 * The social login in production: a configured provider needs its secret, and every address of the
 * flow must be https (the code, the tokens and the client secret travel through them).
 */
function oauthProblems(config: AppConfig): string[] {
    const problems: string[] = [];
    if (!isModuleEnabledIn(config, "oauth")) {
        return problems;
    }
    if (!isHttps(String(config.OAUTH.FRONTEND_REDIRECT_URL ?? ""))) {
        problems.push("OAUTH.FRONTEND_REDIRECT_URL must be an https address");
    }
    for (const [name, provider] of Object.entries(config.OAUTH.PROVIDERS ?? {})) {
        if (provider?.ENABLED !== true) {
            continue; // turned off: the provider answers 404, nothing of it is used
        }
        // A provider the code did not register (a typo in the name, or registerOAuthProvider() runs too late)
        if (!registeredOAuthProviders().some(registered => oauthSettingsKey(registered) === oauthSettingsKey(name))) {
            problems.push(`OAUTH.PROVIDERS.${name} is on but no login provider is registered with that name (registered: ${registeredOAuthProviders().join(", ")}); call registerOAuthProvider() before the server starts`);
            continue;
        }
        if (String(provider.CLIENT_ID ?? "").trim() === "") {
            problems.push(`OAUTH.PROVIDERS.${name}.CLIENT_ID is empty (set TENSHI_OAUTH_${name.toUpperCase()}_CLIENT_ID)`);
        }
        if (String(provider.CLIENT_SECRET ?? "").trim() === "") {
            problems.push(`OAUTH.PROVIDERS.${name}.CLIENT_SECRET is empty (set TENSHI_OAUTH_${name.toUpperCase()}_CLIENT_SECRET)`);
        }
        if (!isHttps(String(provider.REDIRECT_URI ?? ""))) {
            problems.push(`OAUTH.PROVIDERS.${name}.REDIRECT_URI must be an https address`);
        }
        for (const key of ["ISSUER", "AUTHORIZATION_URL", "TOKEN_URL", "JWKS_URL", "API_URL"] as const) {
            const value = String((provider as any)[key] ?? "").trim();
            if (value !== "" && !isHttps(value)) {
                problems.push(`OAUTH.PROVIDERS.${name}.${key} must be an https address`);
            }
        }
    }
    return problems;
}

/**
 * Payments in production: never the fake provider, every provider that is on has its keys, and the
 * addresses where the customers come back (and of the providers' APIs) are https.
 */
function paymentProblems(config: AppConfig): string[] {
    const problems: string[] = [];
    if (!isModuleEnabledIn(config, "payments")) return problems;
    const providers = config.PAYMENTS.PROVIDERS ?? {};
    if (providers.FAKE?.ENABLED === true) {
        problems.push("PAYMENTS.PROVIDERS.FAKE.ENABLED is true: the fake provider charges nothing (development and tests only)");
    }
    for (const key of ["RETURN_URL", "CANCEL_URL", "METHODS_RETURN_URL"] as const) {
        const value = String(config.PAYMENTS[key] ?? "");
        if (value !== "" && !isHttps(value)) problems.push(`PAYMENTS.${key} must be an https address`);
    }
    for (const [name, provider] of Object.entries(providers)) {
        if (provider?.ENABLED !== true) continue;
        problems.push(...missingProviderKeys(name, provider));
        const apiUrl = String(provider.API_URL ?? "").trim();
        if (apiUrl !== "" && !isHttps(apiUrl)) problems.push(`PAYMENTS.PROVIDERS.${name}.API_URL must be an https address`);
    }
    return problems;
}

/** Test keys of the providers that are on (sk_test_..., PayPal sandbox): refused in production unless PAYMENTS.ALLOW_TEST_MODE. */
export function paymentTestModeFindings(config: AppConfig): string[] {
    const findings: string[] = [];
    if (!isModuleEnabledIn(config, "payments")) return findings;
    const stripe = config.PAYMENTS.PROVIDERS?.STRIPE;
    if (stripe?.ENABLED === true && (/^(sk|rk)_test_/.test(String(stripe.SECRET_KEY ?? "")) || /^pk_test_/.test(String(stripe.PUBLISHABLE_KEY ?? "")))) {
        findings.push("PAYMENTS.PROVIDERS.STRIPE has test keys (sk_test_ / pk_test_): no real money is charged");
    }
    const paypal = config.PAYMENTS.PROVIDERS?.PAYPAL;
    if (paypal?.ENABLED === true && String(paypal.MODE ?? "sandbox").toLowerCase() !== "live") {
        findings.push("PAYMENTS.PROVIDERS.PAYPAL.MODE is not \"live\" (the sandbox charges no real money)");
    }
    return findings;
}

/**
 * Things a production server may do on purpose but should know (printed at start, they do not stop
 * it): test keys allowed with PAYMENTS.ALLOW_TEST_MODE, SSRF protection of the webhooks turned off.
 */
export function productionConfigWarnings(config: AppConfig, env: NodeJS.ProcessEnv = process.env): string[] {
    if (env.NODE_ENV !== "production") return [];
    const warnings = config.PAYMENTS?.ALLOW_TEST_MODE === true ? paymentTestModeFindings(config) : [];
    if (isModuleEnabledIn(config, "webhooks") && config.WEBHOOKS.BLOCK_PRIVATE_NETWORKS === false) {
        warnings.push("WEBHOOKS.BLOCK_PRIVATE_NETWORKS is false: webhook URLs may point to private addresses (SSRF)");
    }
    if (isModuleEnabledIn(config, "mcp") && config.MCP?.CLIENT?.BLOCK_PRIVATE_NETWORKS === false) {
        warnings.push("MCP.CLIENT.BLOCK_PRIVATE_NETWORKS is false: the external MCP servers may point to private addresses (SSRF)");
    }
    return warnings;
}

/**
 * Throws when NODE_ENV=production and the configuration is not safe to run.
 * Outside production it does nothing.
 */
export function assertSafeProductionConfig(config: AppConfig,
                                           configPath: string | null = null,
                                           env: NodeJS.ProcessEnv = process.env,
                                           devConfig: any | null = readDevelopmentConfig()): void {
    if (env.NODE_ENV !== "production") {
        return;
    }

    const problems = findProductionConfigProblems(config, devConfig, configPath);
    if (problems.length > 0) {
        throw new Error(
            "Refusing to start in production with an unsafe configuration:\n - " +
            problems.join("\n - ") +
            "\nSet the real values with TENSHI_* environment variables or in the file of the environment (tenshi-config.<environment>.json); npm run tenshi config check -- --env=<environment> lists what is missing."
        );
    }
}
