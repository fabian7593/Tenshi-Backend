#!/usr/bin/env node
/*
    ci-env.js: the environment of the production-mode checks of the CI (the Docker image and newman).

    It writes a KEY=VALUE file (the path is the first argument) with secrets generated on the spot, so
    nothing real and nothing fixed is ever needed: every run of the CI invents its own and they die with
    the job. The file is meant for `docker run --env-file` or for being read into the environment of the
    steps that start the server. The database settings come from the environment of the workflow.

        node .github/scripts/ci-env.js ci.env

    GitHub masks the generated values in the log (::add-mask::) when it runs inside Actions.
*/
const crypto = require("crypto");
const fs = require("fs");

const out = process.argv[2];
if (!out) {
    console.error("usage: node .github/scripts/ci-env.js <output-file>");
    process.exit(1);
}

/** A random hex text of [bytes] bytes (twice as many characters). */
const secret = (bytes = 24) => crypto.randomBytes(bytes).toString("hex");

const values = {
    NODE_ENV: "production",
    // The production guard refuses the tracked development file: the workflow points to a copy with another name
    TENSHI_CONFIG: process.env.TENSHI_CONFIG || "ci-config.json",
    TENSHI_DB_HOST: process.env.TENSHI_DB_HOST || "127.0.0.1",
    TENSHI_DB_PORT: process.env.TENSHI_DB_PORT || "3306",
    TENSHI_DB_USER: process.env.TENSHI_DB_USER || "root",
    TENSHI_DB_PASSWORD: process.env.TENSHI_DB_PASSWORD || "",
    TENSHI_DB_NAME: process.env.TENSHI_DB_NAME || "tenshi_ci_docker",
    TENSHI_JWT_MAIN_SECRET: secret(),
    TENSHI_JWT_REFRESH_SECRET: secret(),
    TENSHI_JWT_FORGOT_SECRET: secret(),
    TENSHI_JWT_REGISTER_SECRET: secret(),
    TENSHI_SECRET_API_KEY: secret(),
    TENSHI_SUPER_ADMIN_PASSWORD: `Aa1!${secret(12)}`,
    TENSHI_WEBHOOKS_ENCRYPTION_KEY: secret(),
    TENSHI_TWO_FACTOR_ENCRYPTION_KEY: secret(),
    TENSHI_MCP_ENCRYPTION_KEY: secret(),
    // The secret of the (disabled) test payment provider is still checked: never the development value
    TENSHI_PAYMENTS_FAKE_WEBHOOK_SECRET: secret(),
    TENSHI__PAYMENTS__RETURN_URL: "https://app.example.com/payments/return",
    TENSHI__PAYMENTS__CANCEL_URL: "https://app.example.com/payments/cancel",
    TENSHI__SERVER__IS_DEBUGGING: "false",
    // No real service in CI: emails to the log, the test providers off (the production guard refuses "fake")
    TENSHI__EMAIL__PROVIDER: "log",
    TENSHI__AI__PROVIDER: "ollama",
    TENSHI__AI__PROFILES: "{}",
    // With no profiles, every tier uses the default model (the check refuses a tier that names a missing profile)
    TENSHI__AI__TIERS: '{"standard":["default"],"advanced":["default"]}',
    TENSHI__EMBEDDINGS__PROVIDER: "local",
    TENSHI__PAYMENTS__PROVIDERS__FAKE__ENABLED: "false",
    TENSHI__SERVER__RATE_LIMIT__ENABLED: "false",
    TENSHI__LOG__LOG_FILE: "false",
    TENSHI_INSTANCES: "1",
};

for (const [key, value] of Object.entries(values)) {
    if (/SECRET|PASSWORD|KEY/.test(key) && value !== "" && process.env.GITHUB_ACTIONS === "true") {
        // Not printed in the log of the job
        console.log(`::add-mask::${value}`);
    }
}
fs.writeFileSync(out, `${Object.entries(values).map(([key, value]) => `${key}=${value}`).join("\n")}\n`, { mode: 0o600 });
console.log(`Wrote ${Object.keys(values).length} settings to ${out} (generated secrets: they exist only for this run)`);
