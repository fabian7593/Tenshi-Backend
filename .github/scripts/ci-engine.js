#!/usr/bin/env node
/*
    ci-engine.js: starts PostgreSQL or SQL Server for one job of the CI, with passwords generated on the spot.

    A service of a workflow starts before the first step, so its password would have to be written in the file. This script starts the
    container itself: it invents the password of the administrator of the server and the one of the user of the tests, masks both in the
    log, waits until the server answers, creates the user with the right to create databases and nothing else, and appends the settings
    the next steps use to GITHUB_ENV. Nothing fixed, nothing real and nothing of the owner of the repository is involved, and
    everything dies with the job.

        node .github/scripts/ci-engine.js postgres
        node .github/scripts/ci-engine.js mssql      (ACCEPT_EULA=Y: the job uses the free Developer edition of Microsoft, only to test)
*/
const crypto = require("crypto");
const fs = require("fs");
const { spawnSync } = require("child_process");

const USER = "tenshi_ci";
const DATABASES = [process.env.TENSHI_TEST_DB_NAME, process.env.TENSHI_TEST_DB_NAME_E2E].filter(Boolean);
// SQL Server asks for capital letters, small letters and digits
const password = () => `Aa1${crypto.randomBytes(24).toString("hex")}`;
const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const ENGINES = {
    postgres: {
        image: "pgvector/pgvector:pg17", port: 5432,
        env: (admin) => ({ POSTGRES_PASSWORD: admin }),
        async createUser(admin, user) {
            const { Client } = require("pg");
            const client = new Client({ host: "127.0.0.1", port: 5432, user: "postgres", password: admin, database: "postgres" });
            await client.connect();
            try {
                // The password is hexadecimal: it cannot close the quotes
                await client.query(`CREATE ROLE ${USER} LOGIN CREATEDB PASSWORD '${user}'`);
                for (const name of DATABASES) await client.query(`CREATE DATABASE "${name}" OWNER ${USER} ENCODING 'UTF8' TEMPLATE template0`);
            } finally {
                await client.end();
            }
            // Only an administrator creates the extension pgvector, so the databases come with it, like the ones an administrator hands over
            for (const database of DATABASES) {
                const inside = new Client({ host: "127.0.0.1", port: 5432, user: "postgres", password: admin, database });
                await inside.connect();
                await inside.query("CREATE EXTENSION vector").finally(() => inside.end());
            }
        },
    },
    mssql: {
        image: "mcr.microsoft.com/mssql/server:2022-latest", port: 1433,
        env: (admin) => ({ ACCEPT_EULA: "Y", MSSQL_PID: "Developer", MSSQL_SA_PASSWORD: admin }),
        async createUser(admin, user) {
            const mssql = require("mssql");
            const pool = await new mssql.ConnectionPool({
                server: "127.0.0.1", port: 1433, user: "sa", password: admin, database: "master", options: { trustServerCertificate: true },
            }).connect();
            try {
                await pool.request().batch(`CREATE LOGIN ${USER} WITH PASSWORD = '${user}'; ALTER SERVER ROLE dbcreator ADD MEMBER ${USER};`);
            } finally {
                await pool.close();
            }
        },
    },
};

(async () => {
    const name = process.argv[2];
    const engine = ENGINES[name];
    if (!engine) throw new Error(`say the engine: ${Object.keys(ENGINES).join(" or ")}`);
    const admin = password();
    const user = password();
    console.log(`::add-mask::${admin}`);
    console.log(`::add-mask::${user}`);

    // The values go in the environment of docker, never in its arguments (-e NAME copies the variable)
    const env = engine.env(admin);
    const started = spawnSync("docker", ["run", "-d", "--name", "tenshi-engine", "-p", `127.0.0.1:${engine.port}:${engine.port}`,
        ...Object.keys(env).flatMap(key => ["-e", key]), engine.image], { stdio: "inherit", env: { ...process.env, ...env } });
    if (started.status !== 0) throw new Error("docker could not start the server");

    let last = null;
    const limit = Date.now() + 120_000;
    for (;;) {
        try {
            await engine.createUser(admin, user);
            break;
        } catch (error) {
            last = error;
            if (Date.now() > limit) throw new Error(`the server did not answer in two minutes (${last.code || "no code"})`);
            await pause(2000);
        }
    }

    const lines = ["TENSHI_DB_", "TENSHI_TEST_DB_"].flatMap(prefix => [
        `${prefix}TYPE=${name}`, `${prefix}HOST=127.0.0.1`, `${prefix}PORT=${engine.port}`, `${prefix}USER=${USER}`, `${prefix}PASSWORD=${user}`,
    ]);
    if (process.env.GITHUB_ENV) fs.appendFileSync(process.env.GITHUB_ENV, `${lines.join("\n")}\n`);
    console.log(`${name} is ready, with the user "${USER}" and a generated password (they exist only for this job)`);
})().catch((error) => {
    console.error(`Could not start the database: ${error.message}`);
    process.exit(1);
});
