#!/usr/bin/env node
/*
    npm run test:engines: the short set of database tests for an engine that is not the recommended one (PostgreSQL, SQL Server).
    The whole suite runs on MariaDB; these are the suites where an engine can answer something else: the migrations, the generic
    repository, the transactions, the locks, the queue, the dates and the money, and the walls between companies.

        npm run test:engines                       both levels
        npm run test:engines -- integration        one level (integration or e2e)
        npm run test:engines -- --list             only the names

    The database is the one of the test settings (docs/en/TESTING.md): DB_TYPE=postgres or mssql in the file of TENSHI_ENV_FILE, in
    .env.test, or TENSHI_TEST_DB_TYPE. Without one it fails: here a skipped test would look like an engine that works.
*/
const path = require("path");
const { spawnSync } = require("child_process");

const SUITES = {
    integration: ["Migrations", "EngineValues", "GenericRepository", "TransactionScope", "Transactions", "JobLock", "JobQueue", "UserAndLogs", "RbacAndSessions",
        "Tenancy", "Billing", "Credits", "UniquePerOwner", "Modules", "RagWords"],
    e2e: ["AuthAndCrud", "Organizations", "TenancyIsolation", "BillingPlans", "Payments", "Credits", "Webhooks", "Reports"],
};

function main(args) {
    const levels = args.filter(arg => !arg.startsWith("-"));
    const unknown = levels.filter(level => SUITES[level] === undefined);
    if (unknown.length > 0) {
        console.error(`Unknown level: ${unknown.join(", ")}. The levels are ${Object.keys(SUITES).join(" and ")}.`);
        return 1;
    }
    const chosen = levels.length > 0 ? levels : Object.keys(SUITES);
    if (args.includes("--list")) {
        chosen.forEach(level => console.log(`${level}: ${SUITES[level].join(", ")}`));
        return 0;
    }
    const jest = require.resolve("jest/bin/jest.js");
    // Each level apart, always one process at a time: the suites of a level share a database
    const failed = chosen.filter(level => spawnSync(process.execPath, [jest, "--selectProjects", level, "--coverage=false", "--maxWorkers=1",
        "--workerIdleMemoryLimit=1024MB", "--testPathPatterns", `[\\\\/]${level}[\\\\/](${SUITES[level].join("|")})\\.(e2e\\.)?test\\.ts$`],
        { cwd: path.join(__dirname, ".."), stdio: "inherit", env: { ...process.env, TENSHI_REQUIRE_DB_TESTS: "1" } }).status !== 0);
    if (failed.length > 0) console.error(`FAILED: ${failed.join(" and ")}`);
    return failed.length > 0 ? 1 : 0;
}

module.exports = { SUITES };
if (require.main === module) process.exit(main(process.argv.slice(2)));
