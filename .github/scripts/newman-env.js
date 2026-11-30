#!/usr/bin/env node
/*
    newman-env.js: writes the Postman environment file the CI gives to newman, so no secret travels in a
    command line. It starts from Tenshi.postman_environment.json (the variables of the collection) and
    fills them from the environment of the step (the values ci-env.js generated); anything missing is
    read from the configuration file in TENSHI_CONFIG (the development one by default).

        node .github/scripts/newman-env.js newman-env.json http://127.0.0.1:3000
*/
const fs = require("fs");
const path = require("path");

const [out, host] = process.argv.slice(2);
if (!out || !host) {
    console.error("usage: node .github/scripts/newman-env.js <output-file> <host>");
    process.exit(1);
}

const root = path.resolve(__dirname, "../..");
const environment = JSON.parse(fs.readFileSync(path.join(root, "Tenshi.postman_environment.json"), "utf8"));
// The configuration is only the fallback: with every value in the environment (the CI) the file may not even exist on this machine
let config = {};
try {
    config = JSON.parse(fs.readFileSync(path.resolve(root, process.env.TENSHI_CONFIG || "tenshi-config.json"), "utf8"));
} catch {
    config = JSON.parse(fs.readFileSync(path.join(root, "tenshi-config.json"), "utf8"));
}

const values = {
    host,
    secret_api_key: process.env.TENSHI_SECRET_API_KEY || config.SERVER?.SECRET_API_KEY || "",
    super_admin_email: process.env.TENSHI_SUPER_ADMIN_EMAIL || config.SUPER_ADMIN?.USER_EMAIL || "",
    super_admin_password: process.env.TENSHI_SUPER_ADMIN_PASSWORD || config.SUPER_ADMIN?.PASSWORD || "",
};
for (const entry of environment.values) {
    if (Object.prototype.hasOwnProperty.call(values, entry.key)) entry.value = values[entry.key];
}
fs.writeFileSync(out, JSON.stringify(environment, null, 2), { mode: 0o600 });
console.log(`Wrote ${out} with ${environment.values.length} variables (no secret is printed)`);
