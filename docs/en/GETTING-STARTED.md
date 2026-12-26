# Getting started

> Español: [docs/es/GETTING-STARTED.md](../es/GETTING-STARTED.md) · [Back to the README](../../README.md) · [Documentation index](README.md)

This guide takes you from nothing to a running API, and then to your first feature, step by step. You can do the work **by hand** (with the CLI) or **with an LLM** (Claude Code or similar); both ways use the same generator, so the result is the same.

**The shortest way, with Claude Code:** in an empty folder, write these two lines and then say what you want to build ("I want a SaaS for barber shops"). It asks, downloads and installs everything, with the web of Tenshi or only this backend. See [The skills](SKILLS.md#install-the-plugin).

```text
/plugin marketplace add fabian7593/Tenshi-Backend
/plugin install tenshi@tenshi
```

## Contents
- [1. What you need](#1-what-you-need)
- [2. Install MariaDB (if you do not have it)](#2-install-mariadb-if-you-do-not-have-it)
- [3. Clone and install](#3-clone-and-install)
- [4. Install the project: `npm run tenshi init`](#4-install-the-project-npm-run-tenshi-init)
- [5. Configure by hand (without the installer)](#5-configure-by-hand-without-the-installer)
- [6. Start the API](#6-start-the-api)
- [7. Your first requests](#7-your-first-requests)
- [8. Two ways to build: by hand or with an LLM](#8-two-ways-to-build-by-hand-or-with-an-llm)
- [9. Build a feature with a spec (the Task module)](#9-build-a-feature-with-a-spec-the-task-module)
- [10. Common errors and how to fix them](#10-common-errors-and-how-to-fix-them)
- [11. Now the web](#11-now-the-web)

## 1. What you need

| Tool | Version | Check with |
|------|---------|------------|
| Node.js | 22.13 or newer (CI runs 22, 24 and 26) | `node --version` |
| npm | the one that comes with Node | `npm --version` |
| Git | any recent one | `git --version` |
| MariaDB | 11.7 or newer (the tests run on 11.8). Vectors need 11.7+ | `mariadb --version` |
| *or* MySQL | 8.0 or newer (no vectors) | `mysql --version` |
| *or* PostgreSQL | 14 or newer | `psql --version` |
| *or* SQL Server | 2022 or newer | `SELECT @@VERSION;` in your client |

Only one database is needed. With no reason to choose another one, take MariaDB; to decide, and for the steps of PostgreSQL and SQL Server, see [Choosing the database](DATABASES.md).

## 2. Install MariaDB (if you do not have it)

Pick one option. Write down the **port**, the **user** and the **password** you choose.

**Windows.** Download the MSI of MariaDB Server 11.8 from <https://mariadb.org/download/>, run it, choose
a root password and keep port `3306`. If you use WAMP, its MariaDB usually listens on `3307` with user
`root` and no password; XAMPP uses `3306`.

**macOS** (Homebrew):

```bash
brew install mariadb
brew services start mariadb
```

**Debian / Ubuntu.** The package of your distribution may be older than 11.7. Add the official repository
first (instructions at <https://mariadb.org/download/?t=repo-config>), then:

```bash
sudo apt update
sudo apt install mariadb-server
sudo systemctl enable --now mariadb
```

**Docker** (any system). Put the password in a file so it never appears in your shell history:

```bash
# mariadb.env  (never commit it)
MARIADB_ROOT_PASSWORD=<choose-a-password>
```

```bash
docker run -d --name tenshi-mariadb -p 3306:3306 --env-file mariadb.env mariadb:11.8
```

**A user for Tenshi (recommended).** Open the client (`mariadb -u root -p`) and run:

```sql
CREATE USER 'tenshi'@'localhost' IDENTIFIED BY '<choose-a-password>';
GRANT ALL PRIVILEGES ON `tenshi`.* TO 'tenshi'@'localhost';
```

With that grant `npm run setup` can create the database `tenshi` by itself. The name in the `GRANT` is the name of your
database: if you give another one to the installer (`--db-name=my_app`), write that one here.


## 3. Clone and install

```bash
git clone https://github.com/fabian7593/Tenshi-Backend.git my-app
cd my-app
git remote rename origin tenshi     # `origin` stays free for the repository of your product
npm ci
```

`npm ci` installs exactly the versions of `package-lock.json`. Optional heavy packages (the local embedding model runtime, Redis client, tus, PDF readers) are *optional dependencies*: they are only used when you turn on the feature that needs them.

## 4. Install the project: `npm run tenshi init`

```bash
npm run tenshi init
```

The installer asks one question at a time and always recommends an answer. When it finishes you have a working project. It does this:

1. asks the **first question, a shortcut** that chooses the modules for you (the table below);
2. asks for the identity of the project (name, and in one line what the product does: without companies, the AI keeps to that);
3. asks for the database (type, host, port, name, user) and then the **password at a hidden prompt**;
4. with "Choose one by one" it asks which optional modules you want (their dependencies are turned on for you); then what kind of SaaS it is (a plain SaaS with one account per person, or one with companies: see [Choose the shape of your product](PRODUCT-SHAPES.md)), payment providers, AI provider and credits, embeddings (it warns about cost), cache driver, file storage and email provider;
5. asks **which environments** you want files for (`local`, `dev`, `staging`, `prod`);
6. asks for the super administrator email and a hidden password;
7. writes a **small** `tenshi-config.json` (the core and what you chose, without any secret), one `tenshi-config.<environment>.json` for each environment, and a `.env` file (what you typed, plus random keys for tokens and encryption; `CHANGE_ME` where only you have the value, such as a provider API key: until you write it, Tenshi treats it as missing, so that provider is not offered and `npm run tenshi config check` names it);
8. runs `npm run setup`, which creates the database, runs the migrations and creates the super administrator;
9. prints the next steps.

### The shortcuts (presets)

Whether your product has companies is a separate question, asked after the shortcut: read [Choose the shape of your product](PRODUCT-SHAPES.md) before you answer it.

| Shortcut | What it turns on (besides the core: login, users, roles, audit, privacy) | `--preset=` |
|----------|---------------------------------------------------------------------------|-------------|
| **Basic** | email, notifications, the preferences of each person (language, theme, which notices they want) and the OpenAPI document | `basic` |
| **SaaS** | Basic, plus billing (plans, subscriptions), payments and organizations. It still asks single or multi tenancy: **multi-tenant is always optional** | `saas` |
| **SaaS with AI** | SaaS, plus `ai`, `credits` (usage per user), `prompts`, `rag` (answers from their documents) and `uploads` (their PDF and Word files) | `saas-ai` |
| **Choose one by one** | nothing: every module is a question (what the installer always did) | `custom` |

What a module needs is turned on too (payments needs billing and the queue, for example) and the installer says so. The same happens with `--tenancy=multi` (or choosing a shape with companies): it turns on `organizations`, with what it needs, even with the Basic or the one-by-one shortcut; if the project has no such module it stops with a clear message. The OpenAPI document is open only in development; in production it is served only to who holds the permission `openapi.read` (`OPENAPI.PRODUCTION: "protected"`), never to the public.

### A small configuration, one file per environment

The `tenshi-config.json` it writes has **only the core and the modules you chose**: the rest uses the defaults of the framework, so a Basic project has a file of less than half the size of the sample. To turn a module on later, add its line to `MODULES` (or run `npm run tenshi module enable <name>`), add its section only if you want values other than the defaults, and run `npm run setup`; `npm run tenshi config check` tells you what is still missing.

Each environment you choose gets `tenshi-config.<environment>.json` (no secrets, so you commit it; `tenshi-config.local.json` is the one git ignores). `TENSHI_ENV=staging` makes the server read the staging file, and `npm run tenshi config check -- --env=staging` checks it in your pipeline without printing a value. See [Configuration](CONFIGURATION.md#one-file-per-environment) and [Deployment](DEPLOYMENT.md#one-configuration-file-per-environment).

It is **idempotent**: the same answers change nothing. It never replaces a different `tenshi-config.json` unless you pass `--force` (and then it keeps a `tenshi-config.json.bak-<date>` copy).

**No questions** (CI, scripts, an LLM): give the answers as options or as a file.

```bash
npm run tenshi init -- --yes --name=my-app --db-type=mariadb --db-host=localhost --db-port=3306 --db-name=my_app --db-user=tenshi --preset=saas --environments=local,prod --tenancy=single
npm run tenshi init -- --answers=./answers.json --yes     # see automation/specs/init-answers.example.json
npm run tenshi init -- --help                              # every option
```

**Other ports, or a web somewhere else.** `--port=3100` changes the port of the server, and `--web-url=http://localhost:3101` says where the web runs. Every address of the configuration follows them: the links of the emails, the return of the payments and the origins that CORS allows. With only the backend, give the address of your own web or app in `--web-url`: that is where the links of the emails open.

**Your time zone.** `--timezone=America/Costa_Rica` is the clock of every date people read, in the web, the emails and the reports. The run with questions proposes the one of your computer. Without questions and without the option it is UTC, so in America a record saved in the evening shows the next day. To change it later: `PLANS.TIMEZONE` (no restart).

**In a fresh clone**, the repository already has a sample `tenshi-config.json`, so the first run without questions stops and asks for `--force`. Add it that first time: the sample is kept as `tenshi-config.json.bak-<date>`. The run with questions simply asks you.

**No option takes a secret.** `--db-password` and anything like `--*token*` or `--*api-key*` are refused, and so is an answers file that contains one. Passwords are typed at the hidden prompt, or read from `TENSHI_DB_PASSWORD` and `TENSHI_SUPER_ADMIN_PASSWORD` in the environment, or written by you in `.env` (which git ignores).

> **On Windows PowerShell**, write the double dash between quotes in every command that has it: `npm run tenshi '--' config check`. Some versions of npm swallow it without them, and then the options do not arrive.

Read next: [Modules and the generator](core/modules-and-generator.md), [CONFIGURATION](CONFIGURATION.md).

## 5. Configure by hand (without the installer)

If you skipped `npm run tenshi init`, the development file `tenshi-config.json` expects MariaDB at `localhost:3306`, user `root`, **empty
password**, database `tenshi`. If that is your setup, skip this step.

Otherwise set environment variables **in the terminal where you will run Tenshi**. They override the file
and you never write a password in a tracked file.

bash / zsh (macOS, Linux, Git Bash):

```bash
export TENSHI_DB_PORT=3306
export TENSHI_DB_USER=tenshi
read -s -p "Database password: " TENSHI_DB_PASSWORD && export TENSHI_DB_PASSWORD && echo
```

PowerShell (Windows):

```powershell
$env:TENSHI_DB_PORT = "3306"
$env:TENSHI_DB_USER = "tenshi"
$env:TENSHI_DB_PASSWORD = Read-Host "Database password"
```

`read -s` and `Read-Host` ask for the password, so it is not saved in the history of your shell. The
variables live only in that terminal. Other variables: `TENSHI_DB_HOST`, `TENSHI_DB_NAME`, `TENSHI_DB_TYPE`
(see [CONFIGURATION](CONFIGURATION.md#db)).

> Want something permanent? Copy `tenshi-config.json` to `tenshi-config.dev.local.json` (git ignores
> `tenshi-config.*.local.json`), change `DB` there, and set `TENSHI_CONFIG=tenshi-config.dev.local.json`.

### Create the database: `npm run setup`

```bash
npm run setup
```

It does four things and prints each one:

1. checks the database server and **creates the database** when it is missing (in a terminal it asks
   first; `npm run setup -- --yes` creates it without asking; `--no-create` never creates it);
2. runs the pending **migrations** (the tables of Tenshi and the ones of your modules);
3. checks the optional features (vectors when `MODULES.vector`);
4. creates the **super administrator** of `SUPER_ADMIN` when it does not exist.

It never prints passwords. Run it again any time: it only does what is missing.

**Why not create the tables at start, like 1.x did?** Changing the schema automatically (`synchronize`)
can drop columns and their data. Migrations are files you can read, review and version. The start only
checks that none is pending.


## 6. Start the API

```bash
npm run dev
```

`npm run dev` runs the TypeScript sources and restarts when you save a file. It reads `tenshi-config.json` and the secrets of
`.env`; with `TENSHI_ENV=staging` it reads `tenshi-config.staging.json`. In another terminal:

```bash
curl http://localhost:3000/health
# {"status":"ok"}
curl http://localhost:3000/ready
# {"status":"ready","checks":{"database":"up"}}
```

`/health` says the process is alive; `/ready` also checks the database. Other ways to start:

| Command | What it runs |
|---------|--------------|
| `npm run dev` | the sources, with reload on changes (development) |
| `npm run start:ts` | the sources, without reload |
| `npm run build && npm start` | the compiled app in `build/` (what production runs) |
| `npm run start:cluster` | several processes: pm2 if installed, the native Node cluster if not (see [DEPLOYMENT](DEPLOYMENT.md)) |

## 7. Your first requests

Most routes need two headers:

- `x-api-key`: the value of `TENSHI_SECRET_API_KEY` in your `.env`. The installer made it. (Without the installer:
  `SERVER.SECRET_API_KEY` in `tenshi-config.json`.);
- `Authorization: Bearer <access_token>`: the token of a login.

**Log in** as the super administrator. The email is `SUPER_ADMIN.USER_EMAIL` in `tenshi-config.json`; the password is the one you
typed in the installer, saved as `TENSHI_SUPER_ADMIN_PASSWORD` in `.env`. (Without the installer: `SUPER_ADMIN.PASSWORD` in
`tenshi-config.json`.)

```bash
curl -X POST http://localhost:3000/auth/login \
  -H "Content-Type: application/json" \
  -H "x-api-key: <your-api-key>" \
  -d '{"email":"admin@example.com","password":"<your-password>"}'
```

The answer has `data.access_token` and `data.refresh_token`. Now **list the users**:

```bash
curl http://localhost:3000/user/get_all \
  -H "x-api-key: <your-api-key>" \
  -H "Authorization: Bearer <access_token>"
```

**Postman.** Import `Tenshi.postman_collection.json` and `Tenshi.postman_environment.json` (both in the
root), select the environment "Tenshi local", fill `secret_api_key`, `super_admin_password` and, after the
login, `auth_jwt`.

**Read the emails without sending any.** To try the sign-up on your computer you need the link of the email that confirms the
account. This writes each email to a file instead of sending it:

```bash
npm run tenshi config set -- EMAIL.PROVIDER=outbox
```

Start the API again. Each email is a file in `.tenshi/outbox/`: open it in the browser and click its link. Before you go live,
choose a real provider ([Notifications and email](modules/notifications-and-email.md)).



## 8. Two ways to build: by hand or with an LLM

Both ways end in the same commands. The LLM only decides *what* to build with you and writes the business rule; a script writes everything repetitive.

| | Way A: by hand (CLI) | Way B: with an LLM |
|---|---|---|
| You run | `npm run tenshi generate module <Name>` or `generate --spec <file>` | You describe the feature in chat |
| The LLM | not needed | reads `AGENTS.md` and the skills in `.claude/skills/`, interviews you, writes the spec, runs the generator |
| Business rule | you write it in the `TODO` of the service | the LLM writes it, with its tests |
| Good for | learning, small modules, scripts | big features, many tables, fast starts |

**Way A, the CLI.** One table from flags, many tables from a spec:

```bash
npm run tenshi generate module Invoice --fields="number:string!,total:number,note:text?" --dry-run   # look first
npm run tenshi generate module Invoice --fields="number:string!,total:number,note:text?"
npm run tenshi generate -- --spec ./my-feature.json        # several tables, relations, extra endpoints
npm run tenshi generate entity tasks Label --belongs-to=Task    # add a table to a module that exists
npm run tenshi generate endpoint tasks Task archive --method=POST
npm run tenshi module status                               # which modules are on, installed, with data
npm run tenshi map                                         # .tenshi/map.md: the project in one file
npm run tenshi config set -- TENANCY.SEATS=false --dry-run # change a key of the configuration, checked before it is written
npm run tenshi plans -- apply --file=plans.json --dry-run  # the plans, prices, coupons and credits from a file
```

**The map of the project.** `npm run tenshi map` writes `.tenshi/map.md` (and `.tenshi/map.json`): for every module its main files, its routes with who may call them (`public`, `login` or a permission), its events, its tables and its tests. A person or an LLM reads that one file first and opens only the files it points to, instead of searching the whole project, and that saves a lot of tokens. It is generated from the registry of the modules and the OpenAPI document, so it cannot say anything the code does not; run it again after you add or change a module, a route or a table (a test fails when the map is old, as it does for the contract).

The generator never overwrites a file (existing files are reported as `kept`). After writing it runs `npm run contract` and the tests it wrote; use `--no-contract` or `--no-tests` to skip them, and `--dry-run` to write nothing.

**Way B, an LLM.** Open the project with Claude Code (or another agent that reads `AGENTS.md`). The agent **reads `.tenshi/map.md` first** and only then opens files. The repository ships these skills:

| Skill | Use it to |
|---|---|
| `tenshi-new` | start from an idea: it asks, recommends the options, downloads Tenshi and the web if you want them, and installs. It comes with the plugin |
| `tenshi-advisor` | choose the kind of SaaS, the plans, the payments and the modules, with the reason. It writes nothing |
| `tenshi-init` | install the project (runs `npm run tenshi init` for you, never asks for a password in chat) |
| `tenshi-saas-shape`, `tenshi-billing-setup`, `tenshi-payments-setup`, `tenshi-ai-setup`, `tenshi-languages` | set the model, the plans, the payments, the AI and the languages by answering questions ([The skills](SKILLS.md)) |
| `tenshi-feature` | build a feature from a conversation: spec, generator, business rule, tests |
| `tenshi-module` | add or change a module, an entity or an endpoint |
| `tenshi-verify` | run typecheck, lint, tests and the contract check |
| `tenshi-upgrade` | bring a new version of Tenshi to your project, or move a 1.x project ([UPGRADING](UPGRADING.md)) |

The five rules in `AGENTS.md` are the same for a person: script first, never a secret in a command or a committed file, never delete data, imports by alias, and `npm run contract` after a route changes. More in [Working with Claude](WORKING-WITH-CLAUDE.md).

## 9. Build a feature with a spec (the Task module)

Goal: lists of tasks, each task belongs to a list, and a `complete` action marks a task as done. The repository has this spec as an example: `automation/specs/examples/task-list.json` (it also has a JSON Schema, `automation/specs/tenshi-spec.schema.json`, so your editor can validate and complete it).

**1. Read the spec.** Two tables, one relation, one extra endpoint:

```json
{
  "module": "tasks",
  "tables": [
    { "name": "TaskList", "fields": [ { "name": "title", "type": "string", "required": true, "unique": true }, "notes:text?" ] },
    { "name": "Task", "fields": [ { "name": "title", "type": "string", "required": true, "index": true }, { "name": "done", "type": "boolean" }, { "name": "due_date", "type": "date", "required": false } ] }
  ],
  "relations": [ { "type": "one-to-many", "parent": "TaskList", "child": "Task", "field": "list_id", "required": true, "onDelete": "CASCADE" } ],
  "endpoints": [ { "table": "Task", "name": "complete", "method": "POST", "path": "complete", "body": { "id": "int", "note": "string?" }, "response": { "id": "int", "done": "boolean" }, "audited": true } ]
}
```

**2. Look before you write:**

```bash
npm run tenshi generate -- --spec automation/specs/examples/task-list.json --dry-run
```

**3. Generate.** The command writes the entities, one migration for the whole module, DTOs, validations, repositories, services, controllers, routes, the `defineModule`, the unit/integration/e2e tests and the line in `src/appModules.ts`, then runs `npm run contract` and the tests it wrote:

```bash
npm run tenshi generate -- --spec automation/specs/examples/task-list.json
npm run setup        # runs the new migration (idempotent)
npm run dev
```

**4. Try it.** Log in (section 7), then create a list and a task. Every answer has the same envelope: `status`, `data`, `info`; see the real examples in [Layers and a request from end to end](core/request-lifecycle.md).

```bash
curl -X POST http://localhost:3000/tasklist/add -H "x-api-key: <your-api-key>" -H "Authorization: Bearer {{token}}" -H "Content-Type: application/json" -d '{"title":"Groceries"}'
curl -X POST http://localhost:3000/task/add -H "x-api-key: <your-api-key>" -H "Authorization: Bearer {{token}}" -H "Content-Type: application/json" -d '{"title":"Buy milk","list_id":1}'
```

**5. Write the business rule.** The `complete` endpoint exists with a `TODO` in `src/modules/tasks/services/TaskService.ts`; until you write it, it answers 500 "not written yet" (with a reference in the log). Replace the `TODO` with your rule, then run the test the generator left as `it.todo`.

**6. Check everything:**

```bash
npm run typecheck && npm run lint
npx jest test/unit/Task.test.ts
npm run contract -- --check      # openapi.json, Postman and the client are up to date
```

**What to read next:** [Modules and the generator](core/modules-and-generator.md) explains each generated file; [OpenAPI and the generator](modules/openapi-and-generator.md) explains the contract; [Roles and permissions](modules/roles-and-permissions.md) explains the `grantTo` lines in the generated module.

**Do you want to write a module by hand?** You can, but start from the generated one: open the files of `src/modules/tasks/` in this order: `routers`, `controllers`, `services`, `repositories`, `dtos`, `validations`, and `TasksModule.ts`. That is exactly the order of a request (see [Layers and a request from end to end](core/request-lifecycle.md)).
## 10. Common errors and how to fix them

The start and `npm run setup` explain what failed in one line. These are the messages and what to do.

| Message (beginning) | Why | What to do |
|---------------------|-----|------------|
| `Cannot reach the database server at <host>:<port> (ECONNREFUSED)` | The database server is not running, or the host/port are wrong. | Start it. Check `DB.HOST` / `DB.PORT` or `TENSHI_DB_HOST` / `TENSHI_DB_PORT` (the development file uses port `3306`). |
| `Access denied for the user "<user>"` | Wrong user or password. | Check `DB.USER` and `TENSHI_DB_PASSWORD`. |
| `The database "<name>" does not exist` | First run. | `npm run setup` (the user needs the `CREATE` privilege), or create it: `CREATE DATABASE tenshi CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;` |
| `The user "<user>" cannot open the database "<name>"` / `cannot create the database` | The user has no rights on it. | Ask an administrator: `GRANT ALL PRIVILEGES ON tenshi.* TO 'tenshi'@'%';` |
| `The database "<name>" has N pending migration(s)` | New code with new tables. | `npm run migration:run` (`npm run setup` the first time), or set `DB.MIGRATIONS_RUN=true`. |
| `MODULES.vector is true but MariaDB <version> has no VECTOR type` | Vectors need MariaDB 11.7+. | Upgrade the server or set `MODULES.vector` to `false`. |
| `Configuration file not found: <path>` | Wrong `TENSHI_CONFIG`, a `TENSHI_ENV` without its `tenshi-config.<environment>.json`, or `NODE_ENV=production` without `tenshi-config.prod.json`. | Create the file or fix the path or the name. |
| `Refusing to start in production with an unsafe configuration: ...` | The [startup guard](CONFIGURATION.md#production-startup-guard) found a problem. | Each line names a key: set its real value with its environment variable (or in the file of the environment). `npm run tenshi config check -- --env=prod` lists every one at once. |
| `Environment variable X must be a number` / `must be valid JSON` | A `TENSHI_*` value has the wrong type. | Fix the variable. |
| `Run the pending migrations first (...)` (`migration:generate`) | The new migration is the difference **after** the pending ones. | `npm run migration:run`, then generate again. |
| `The database already matches the entities: nothing to generate.` | The entity is not registered, or the table exists. | Add the entity to the `entities` of its module. |
| `Give the migration a name that starts with a letter` | `npm run migration:generate` without a name. | `npm run migration:generate -- AddTasks` (note the `--`). |
| `Another process is running the migrations` | Two processes migrating at once. | Wait and run again (a lock protects you). |
| `EMAIL.PROVIDER is "smtp" but EMAIL.HOST is empty` (warning) | No email provider configured. | Nothing is sent (the log transporter takes its place). Configure [email](modules/notifications-and-email.md) when you need it. |
| `400 Missed Required Header` on every request | Missing `x-api-key`. | Send it: it is `TENSHI_SECRET_API_KEY` in `.env`. |
| `401 You are not signed in` | Missing `Authorization` on a private route. | Log in and send the access token. |
| `403` with a valid token | The role lacks the permission of the module (`GET /me/permissions`), or the row belongs to another user. | Give the permission to the role with `/roles` (see [users and roles](modules/roles-and-permissions.md)). |
| `404 "AI is turned off"` (or OAuth, payments, webhooks) | The feature flag is off. | Set `MODULES.ai` (`MODULES.oauth`, `MODULES.payments`, `MODULES.webhooks`) to `true`: applied live. |

## 11. Now the web

The screens are another project, [Tenshi Frontend](https://github.com/fabian7593/Tenshi-Frontend). Put it next to the folder of the backend, with
the API running:

```bash
cd ..
git clone https://github.com/fabian7593/Tenshi-Frontend.git web
cd web
npm ci
npx tsx scripts/tf.ts init --backend-env=../my-app/.env    # asks a few questions; it takes the API key from the file of the backend
npm run dev                                        # http://localhost:3001/sign-in
```

Sign in with the email and the password of the super administrator. From there: [Getting started with the web](https://github.com/fabian7593/Tenshi-Frontend/blob/main/docs/en/getting-started.md)
and [how it makes the screens of your tables](https://github.com/fabian7593/Tenshi-Frontend/blob/main/docs/en/generator.md).

You already have your own web or a mobile app? Then you do not need this step: the API is complete, and `client/tenshi-client.ts` is
its typed client.

---
**Previous:** [Documentation index](README.md) · **Next:** [Architecture](ARCHITECTURE.md) · **Index:** [Documentation index](README.md)

