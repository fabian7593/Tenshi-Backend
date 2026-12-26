# 0034. One SQL dialect, translated at the connection

**Status:** accepted

## Context

`DB.TYPE` accepted `postgres` and `mssql` since the first version, but only MariaDB and MySQL worked: about 120 migrations and hundreds of queries were written in the SQL of MySQL, and so is the code of every project made with Tenshi. People asked for PostgreSQL (what their cloud runs) and for SQL Server (what their customers already pay).

## Decision

- **Tenshi and its projects keep one SQL, the one of MySQL.** A translator (`tenshi/persistance/Dialect/`) sits on the connection and writes each statement for the engine of `DB.TYPE`: the values, the names, the dates, `ON DUPLICATE KEY UPDATE`, `INSERT IGNORE`, `LIMIT`, JSON, the locks, `CREATE TABLE` and `ALTER TABLE`, and the number of rows and the new id of the answer.
- **On MariaDB and MySQL nothing is translated**: the statement goes out as it was written, so the recommended engine pays nothing for this.
- **The migrations are the same files on every engine.** A new database, whatever its engine, runs all of them in order.
- **What the engines do differently is prepared once, when the database is created** (`npm run setup`): the extension `citext` in PostgreSQL, a collation without capital letters and `READ_COMMITTED_SNAPSHOT` in SQL Server. `npm run doctor` checks it.
- **A minimum version per engine** (PostgreSQL 14, SQL Server 2022), and the setup stops on an older one.
- **MariaDB stays the default.** The whole suite runs on it; on the other two runs the short set of `npm run test:engines`, in their own job of the CI.

## Alternatives considered

- **Rewrite every query with the query builder of the ORM.** It touches hundreds of queries that work and are tested, and the SQL of each project would still be its own problem.
- **One set of migrations per engine.** Three files to write and to test for each change, and the day one is forgotten only that engine breaks.
- **Create the tables from the entities on the other engines.** Quick for a new database, but the next version would have no way to change it.

## Consequences

- A person learns one SQL. A migration of the generator runs on the four engines.
- A statement that only one engine understands is not portable, and the translator cannot help: the rules are in [Choosing the database](../DATABASES.md#you-write-the-sql-once).
- The translator is code of the framework: each new form of SQL that Tenshi uses needs its case and its unit test. A test reads every statement of `tenshi/` and `src/`, so one without a translation fails there and not in the installation of a customer.
- Moving the data of a running project from one engine to another is not part of this.

## Related guides and tests

- [Choosing the database](../DATABASES.md), [Configuration](../CONFIGURATION.md), [Testing](../TESTING.md)
- `test/unit/SqlDialect.test.ts` (the translator), `test/unit/SqlEveryEngine.test.ts` (every statement in the code has a translation), `test/integration/EngineValues.test.ts` (the same values on every engine), `test/unit/DatabaseEngines.test.ts`, `scripts/test-engines.js`
