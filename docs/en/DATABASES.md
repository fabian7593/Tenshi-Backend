# Choosing the database

> Español: [docs/es/DATABASES.md](../es/DATABASES.md) · Index: [Documentation index](README.md)

Tenshi keeps its data in one of four engines: **MariaDB, MySQL, PostgreSQL or SQL Server**. The key `DB.TYPE` says which one. Your code does not change: you write each migration and each query once, and it runs on all of them.

## Contents
- [Which one do I choose?](#which-one-do-i-choose)
- [The four, side by side](#the-four-side-by-side)
- [One example per engine](#one-example-per-engine)
- [What is different on each engine](#what-is-different-on-each-engine)
- [You write the SQL once](#you-write-the-sql-once)
- [When it does not start](#when-it-does-not-start)

## Which one do I choose?

**With no reason to choose another one, take MariaDB.** It is free, Tenshi is written and tested on it first, and it has everything inside: nothing else to install.

| Your case | Choose | Why |
|---|---|---|
| You start from zero | MariaDB | The recommended one. The installer offers it first |
| Your hosting only gives you MySQL 8 | MySQL | It speaks the same language as MariaDB. It has no vectors |
| Your team knows PostgreSQL, or your cloud already runs one with its backups | PostgreSQL | One server less to learn and to look after |
| You sell to a company that already pays for SQL Server | SQL Server | Their people keep their backups, their permissions and their tools |

**Choose at the start.** The same project can run on another engine tomorrow, but Tenshi does not move your data from one to the other: that is a job of its own.

**Example.** A clinic with its own IT department asks you to install your SaaS in its server, and its rule is "everything in SQL Server". You keep developing on MariaDB, and that installation has `DB.TYPE: "mssql"` in its configuration file.

## The four, side by side

| | MariaDB | MySQL | PostgreSQL | SQL Server |
|---|---|---|---|---|
| `DB.TYPE` | `mariadb` | `mysql` | `postgres` | `mssql` |
| Oldest version | 11.7 | 8.0 | 14 | 2022 |
| Usual port | 3306 | 3306 | 5432 | 1433 |
| Price of the engine | Free | Free (Community) | Free | Paid in production. Developer is free to develop and test; Express is free with a limit of size |
| What its user needs so `npm run setup` creates the database | `CREATE` | `CREATE` | `CREATEDB` | The role `dbcreator` |
| Vectors (the module `vector`) | Yes | No | With the extension pgvector | No |
| The search by words in your documents (the module `rag`) | Its FULLTEXT index | Its FULLTEXT index | Its own text search | It counts how many of the words each piece has |

Every change of Tenshi runs its whole suite of tests on MariaDB 11.8, and a shorter one (`npm run test:engines`) on PostgreSQL 17 and SQL Server 2022. MySQL has no run of its own: it uses the same SQL as MariaDB, so run `npm run test:engines` on yours before you publish.

## One example per engine

Each example starts a server with Docker for your computer, creates a user for Tenshi and runs the installer. The password goes in a file, so it is never in the history of your shell, and you never commit that file. The installer asks for the password with a hidden prompt.

### MariaDB

The complete steps, also without Docker, are in [Getting started](GETTING-STARTED.md#2-install-mariadb-if-you-do-not-have-it).

```bash
npm run tenshi init -- --db-type=mariadb --db-user=tenshi
```

### PostgreSQL

```bash
# postgres.env  (never commit it)
POSTGRES_PASSWORD=<choose-a-password>
```

```bash
docker run -d --name tenshi-postgres -p 5432:5432 --env-file postgres.env pgvector/pgvector:pg17
```

That image is PostgreSQL 17 with pgvector inside. Open the client (`psql -U postgres`) and create the user:

```sql
CREATE ROLE tenshi LOGIN CREATEDB PASSWORD '<choose-a-password>';
```

```bash
npm run tenshi init -- --db-type=postgres --db-user=tenshi
```

### SQL Server

The container asks you to accept the license of Microsoft (`ACCEPT_EULA=Y`): read it first. The password needs 8 characters or more, with capital letters, small letters and digits.

```bash
# mssql.env  (never commit it)
ACCEPT_EULA=Y
MSSQL_SA_PASSWORD=<choose-a-password>
```

```bash
docker run -d --name tenshi-mssql -p 1433:1433 --env-file mssql.env mcr.microsoft.com/mssql/server:2022-latest
```

Open any client as `sa` and create the user:

```sql
CREATE LOGIN tenshi WITH PASSWORD = '<choose-a-password>';
ALTER SERVER ROLE dbcreator ADD MEMBER tenshi;
```

```bash
npm run tenshi init -- --db-type=mssql --db-user=tenshi
```

`--db-type` brings the usual port of the engine. Write `--db-port` only when yours is another one.

## What is different on each engine

`npm run setup` prepares all of this in a database it creates. If an administrator creates the database for you, this is what to ask for; `npm run doctor` says what is missing.

**PostgreSQL**
- **The extension `citext`.** It makes `Ana@example.com` and `ana@example.com` the same email, as in the other engines. The owner of the database can create it.
- **The user must be the owner of the database.** Since PostgreSQL 15, only the owner creates tables.
- **The extension `vector` (pgvector)** only if you turn on the module `vector`. PostgreSQL lets only an administrator of the server create it. If your user is not one, `npm run setup` stops and says so: the administrator runs `CREATE EXTENSION IF NOT EXISTS vector;` once in your database, and you repeat the setup.

**SQL Server**
- **A collation that ends in `CI_AS`** (it does not tell capital letters apart). It is the usual one. If your server has another, the setup gives a correct one to the database it creates.
- **`READ_COMMITTED_SNAPSHOT` on**, so who reads does not wait for who writes.
- **SQL Server logins** (the "mixed mode" of its settings): Tenshi signs in with a user and a password.

## You write the SQL once

Tenshi and your project speak **one SQL, the one of MySQL**. Between your code and the server there is a translator that writes each statement for the engine of `DB.TYPE`. On MariaDB and MySQL nothing is translated.

```ts
// A migration, the same for the four engines
await queryRunner.query("CREATE TABLE `visits` (`id` int NOT NULL AUTO_INCREMENT, `pet_id` int NOT NULL, `note` varchar(200) NULL, " +
    "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (`id`), KEY `IDX_visits_pet` (`pet_id`)) ENGINE=InnoDB");

// A query, the same for the four engines
const last = await manager.query("SELECT `id`, `note` FROM `visits` WHERE `pet_id` = ? ORDER BY `id` DESC LIMIT 5", [petId]);
```

| You write | In PostgreSQL it becomes | In SQL Server it becomes |
|---|---|---|
| `?` for a value | `$1` | `@0` |
| `int ... AUTO_INCREMENT` | `integer ... AS IDENTITY` | `int IDENTITY` |
| `varchar(200)`, which ignores capital letters | `citext`, with its limit of 200 | `nvarchar(200)` |
| `datetime` | `timestamptz(3)` | `datetime2(3)` |
| `ON DUPLICATE KEY UPDATE` | `ON CONFLICT ... DO UPDATE` | `MERGE` |
| `LIMIT 5` | the same | `TOP` or `OFFSET ... FETCH` |
| `GET_LOCK` (one process at a time) | an advisory lock | `sp_getapplock` |

The answer is also the one of MySQL: `insertId`, `affectedRows`, the dates as `Date` and the codes of the errors (`ER_DUP_ENTRY`, `ER_LOCK_DEADLOCK`). A `datetime` keeps its milliseconds there, because those two engines round to the next second and a date of "now" would be in the future.

Five rules keep your SQL working everywhere:

1. **The values always travel apart**, with `?`. It is also what stops a SQL injection.
2. **Write the SQL of MySQL**, also when your server is PostgreSQL. What only one engine has ties your project to it.
3. **Prefer the repository and the generator.** `npm run tenshi generate` writes the table, its migration and its queries for you, and `npm run migration:generate` compares your entities with the database on the four engines and writes the same common SQL.
4. **`assertMySqlFamily` in a generated migration is not a limit.** It is an old name: it checks that the engine is one of the four.
5. **Try it on your engine.** `npm run test:engines` runs the short set of tests on the database of your test settings ([Testing](TESTING.md#the-tests-on-another-engine)).

If a statement has no equivalent, the error says which part and on which engine, before anything runs. SQL written for one engine (with its own `"names"`, `[names]` or `$1`) goes as you wrote it.

**The backup of `npm run module:purge`** has the tables and the rows on MariaDB and MySQL. On PostgreSQL and SQL Server it has the rows: to restore it, turn the module on, run `npm run migration:run` and then the file.

Why it was made this way: [ADR 0034](adr/0034-one-sql-dialect-translated.md).

## When it does not start

| Message | Usual cause | What to do |
|---|---|---|
| `Cannot reach the database server` | It is not running, or the host or the port are wrong | Start it. Check `DB.HOST` and `DB.PORT` |
| `The database "..." does not exist` | It was never created | `npm run setup` |
| `Access denied for the user` | The user or the password | Check `DB.USER` and `TENSHI_DB_PASSWORD`. In SQL Server, also that it accepts SQL Server logins |
| `The user "..." has no rights in the database` | PostgreSQL 15 or newer, and the user is not the owner | Run the `ALTER DATABASE ... OWNER TO` of the message |
| `the server is too old` | An older version than the table above | Update the server |

---
**Previous:** [Getting started](GETTING-STARTED.md) · **Next:** [Configuration](CONFIGURATION.md) · **Index:** [Documentation index](README.md)
