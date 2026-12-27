#!/usr/bin/env node
/*
    ci-configs.js: the configurations a project may have, to prove that the tests say the same with any of them.

        node .github/scripts/ci-configs.js                 the names
        node .github/scripts/ci-configs.js <name>          writes tenshi-config.json (and .env, when its keys go there) in this folder
        node .github/scripts/ci-configs.js --check-sample  the tenshi-config.json of the repository of Tenshi is its sample one

    It replaces the configuration of the folder it runs in: it is for a runner or for a copy, so outside of GitHub it asks for --force.
*/
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ROOT = process.cwd();
const FILE = path.join(ROOT, "tenshi-config.json");
const SAMPLE = path.join(ROOT, "automation/sample/tenshi-config.json");
const readSample = () => JSON.parse(fs.readFileSync(SAMPLE, "utf8"));

/** Sets the key [dotted] ("A.B.C") of [config]. */
function set(config, dotted, value) {
    const keys = dotted.split(".");
    const last = keys.pop();
    const target = keys.reduce((current, key) => (current[key] = current[key] ?? {}), config);
    target[last] = value;
}

/** Every optional module of the sample, on or off (the ones it does not name are on by default). */
function modules(config, on) {
    const names = new Set([...Object.keys(config.MODULES), "organizations", "cache"]);
    for (const name of names) config.MODULES[name] = on.includes("*") || on.includes(name);
}

/** The keys that leave the file and go to .env, with a value invented here. */
const SECRETS = {
    TENSHI_SECRET_API_KEY: "SERVER.SECRET_API_KEY", TENSHI_JWT_MAIN_SECRET: "JWT.MAIN_TOKEN.SECRET_KEY",
    TENSHI_JWT_REFRESH_SECRET: "JWT.REFRESH_TOKEN.SECRET_KEY", TENSHI_JWT_FORGOT_SECRET: "JWT.FORGOT_PASS_TOKEN.SECRET_KEY",
    TENSHI_JWT_REGISTER_SECRET: "JWT.REGISTER_TOKEN.SECRET_KEY", TENSHI_SUPER_ADMIN_PASSWORD: "SUPER_ADMIN.PASSWORD",
    TENSHI_TWO_FACTOR_ENCRYPTION_KEY: "TWO_FACTOR.ENCRYPTION_KEY", TENSHI_WEBHOOKS_ENCRYPTION_KEY: "WEBHOOKS.ENCRYPTION_KEY",
    TENSHI_MCP_ENCRYPTION_KEY: "MCP.ENCRYPTION_KEY", TENSHI__PAYMENTS__PROVIDERS__FAKE__WEBHOOK_SECRET: "PAYMENTS.PROVIDERS.FAKE.WEBHOOK_SECRET",
};
function secretsToEnv(config) {
    const lines = Object.entries(SECRETS).map(([name, key]) => {
        set(config, key, "");
        return `${name}=Aa1!${crypto.randomBytes(20).toString("hex")}`;
    });
    // A project writes its database there too: the tests must not reach it
    return [...lines, "TENSHI_DB_HOST=127.0.0.1", "TENSHI_DB_PORT=1", "TENSHI_DB_NAME=the_project", ""].join("\n");
}

/** What each configuration changes of the sample one; it answers the text of .env, if it has one. */
const CONFIGURATIONS = {
    // A product for one person, in Spanish: no companies, two languages, the light theme, its keys in .env, and only what it needs
    spanish(config) {
        modules(config, ["email", "notification", "preferences", "openapi", "billing", "payments", "queue", "ai", "credits", "document", "uploads"]);
        set(config, "COMPANY.NAME", "Mi Producto");
        set(config, "SERVER.DEFAULT_LANGUAGE", "es");
        set(config, "PREFERENCES.LANGUAGES", ["es", "en"]);
        set(config, "PREFERENCES.THEMES", ["light"]);
        set(config, "PLANS.TIMEZONE", "America/Costa_Rica");
        for (const section of ["WEBHOOKS", "MCP", "OAUTH", "MATCHER", "VECTOR", "UDC", "REPORTS", "SCHEDULES"]) delete config[section];
        const env = secretsToEnv(config);
        for (const section of ["WEBHOOKS", "MCP"]) delete config[section];
        return env;
    },
    // The smallest one: the preset Basic of the installer
    basic(config) {
        modules(config, ["email", "notification", "preferences", "openapi"]);
        for (const section of ["AI", "EMBEDDINGS", "MATCHER", "VECTOR", "OAUTH", "WEBHOOKS", "MCP", "PLANS", "PAYMENTS", "CREDITS", "UPLOADS", "UDC", "QUEUE", "FILE_STORAGE",
            "REPORTS", "SCHEDULES"]) delete config[section];
    },
    // Agencies with their clients, and every module
    everything(config) {
        modules(config, ["*"]);
        set(config, "EMBEDDINGS.PROVIDER", "ai");
        Object.assign(config.TENANCY, {
            MODE: "multi", SUB_ACCOUNTS: true, SIGNUP_CREATES_ORGANIZATION: true, ORG_CUSTOM_ROLES: true, ORG_BRANDING: "white_label",
        });
    },
    // The sample one, with every key empty: they are in .env
    secrets(config) {
        return secretsToEnv(config);
    },
};

function main(args) {
    const [name] = args.filter(arg => arg !== "--force");
    if (name === undefined) {
        console.log(Object.keys(CONFIGURATIONS).join("\n"));
        return 0;
    }
    if (name === "--check-sample") {
        if (JSON.stringify(readSample()) === JSON.stringify(JSON.parse(fs.readFileSync(FILE, "utf8")))) return 0;
        console.error("tenshi-config.json and automation/sample/tenshi-config.json are different: write the same change in both");
        return 1;
    }
    if (CONFIGURATIONS[name] === undefined) {
        console.error(`Unknown configuration "${name}". They are: ${Object.keys(CONFIGURATIONS).join(", ")}`);
        return 1;
    }
    if (process.env.GITHUB_ACTIONS !== "true" && !args.includes("--force")) {
        console.error(`This replaces ${FILE}. Run it in a copy of the project, with --force`);
        return 1;
    }
    const config = readSample();
    const env = CONFIGURATIONS[name](config);
    fs.writeFileSync(FILE, `${JSON.stringify(config, null, 4)}\n`);
    if (env !== undefined) fs.writeFileSync(path.join(ROOT, ".env"), env, { mode: 0o600 });
    console.log(`tenshi-config.json is now "${name}"${env !== undefined ? ", with its keys in .env" : ""}`);
    return 0;
}

process.exit(main(process.argv.slice(2)));
