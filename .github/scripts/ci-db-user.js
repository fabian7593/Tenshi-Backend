#!/usr/bin/env node
/*
    ci-db-user.js: gives the CI a database user with a password generated on the spot.

    The MariaDB service of the workflow starts with an empty root password (it only exists inside the job,
    reachable only from the runner). This script connects as root, creates the user "tenshi_ci" with a random
    password, masks the password in the log and appends the settings the next steps use to GITHUB_ENV
    (TENSHI_DB_USER / TENSHI_DB_PASSWORD for the app and TENSHI_TEST_DB_USER / TENSHI_TEST_DB_PASSWORD for
    the tests). Nothing fixed, nothing real and nothing of the owner of the repository is involved.

        node .github/scripts/ci-db-user.js
*/
const crypto = require("crypto");
const fs = require("fs");
const mysql = require("mysql2/promise");

(async () => {
    const password = crypto.randomBytes(24).toString("hex");
    const user = "tenshi_ci";
    console.log(`::add-mask::${password}`);

    const connection = await mysql.createConnection({
        host: process.env.TENSHI_TEST_DB_HOST || "127.0.0.1",
        port: Number(process.env.TENSHI_TEST_DB_PORT || 3306),
        user: "root",
    });
    await connection.query(`CREATE USER IF NOT EXISTS '${user}'@'%' IDENTIFIED BY ${connection.escape(password)}`);
    await connection.query(`ALTER USER '${user}'@'%' IDENTIFIED BY ${connection.escape(password)}`);
    await connection.query(`GRANT ALL PRIVILEGES ON *.* TO '${user}'@'%'`);
    await connection.end();

    const lines = [
        `TENSHI_DB_USER=${user}`, `TENSHI_DB_PASSWORD=${password}`,
        `TENSHI_TEST_DB_USER=${user}`, `TENSHI_TEST_DB_PASSWORD=${password}`,
    ];
    if (process.env.GITHUB_ENV) fs.appendFileSync(process.env.GITHUB_ENV, `${lines.join("\n")}\n`);
    console.log(`Database user "${user}" created with a generated password (it exists only for this job)`);
})().catch((error) => {
    console.error(`Could not create the database user: ${error.message}`);
    process.exit(1);
});
