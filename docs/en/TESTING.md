# Testing

Tenshi has three levels of tests, one command for each, and a few "convention tests" that stop the code from drifting. This page shows how to run them, how the database tests find their credentials, which tests are opt-in, and how to write a test for a module you generated.

## Contents

- [Run the tests now](#run-the-tests-now)
- [The three levels](#the-three-levels)
- [The configuration of the tests](#the-configuration-of-the-tests)
- [Only the tests of the modules you use: `npm run test:modules`](#only-the-tests-of-the-modules-you-use-npm-run-testmodules)
- [Where the database tests find their credentials](#where-the-database-tests-find-their-credentials)
- [Start a local MariaDB for the tests](#start-a-local-mariadb-for-the-tests)
- [The tests on another engine](#the-tests-on-another-engine)
- [Opt-in tests](#opt-in-tests)
- [Coverage](#coverage)
- [Typecheck and lint](#typecheck-and-lint)
- [The convention tests](#the-convention-tests)
- [Who may call what, and who reaches what](#who-may-call-what-and-who-reaches-what)
- [Write a test for a generated module](#write-a-test-for-a-generated-module)
- [Read the test names in the module guides](#read-the-test-names-in-the-module-guides)
- [Journeys](#journeys)
- [Load tests](#load-tests)
- [Flaky tests: tips](#flaky-tests-tips)
- [Try it yourself](#try-it-yourself)

## Run the tests now

```bash
npm run test:unit
```

It needs **no database and no network**. You should see Jest list `unit` suites and end with `Tests: ... passed`. The unit level also runs the convention tests, so it is a fast way to know that you did not break a rule.

The other two levels need a MariaDB. Without one, their database suites are **skipped**, not failed (unless `TENSHI_REQUIRE_DB_TESTS=1`, as in CI).

## The three levels

Jest runs three "projects" (`jest.config.js`). Each has its own setup file in `test/support/`.

| Level | Folder | Command | What it uses | What it proves |
|-------|--------|---------|--------------|----------------|
| unit | `test/unit/` | `npm run test:unit` | no database, no network; fakes from `test/support` (`FakeRepository`, `FakeRedis`, `FakeS3Server`, `FakeMcpServer`, `FakeOAuthServer`) | one class or rule: services, validation, config, the generators, the conventions |
| integration | `test/integration/` | `npm run test:integration` | a MariaDB test database; repositories and services for real | queries, migrations, transactions, tenant filter, concurrency |
| e2e | `test/e2e/` | `npm run test:e2e` | the whole Express app **in the same process** with `supertest`, against the e2e database | the routes: JSON in, status and JSON out, permissions, the order of the steps |

`npm test` runs all three, one process at a time (`--runInBand`). Database suites share a database, so they must not run in parallel.

What each setup file does for you:

- **all levels:** `NODE_ENV=test`, no log files, the email provider is `log` (nothing is sent), scheduled jobs off, and the AI and embeddings providers are the deterministic **fake** ones (no network, no keys, no cost).
- **unit:** the database points to an unreachable port (a test that touches it fails at once), and token revocation is `memory`.
- **integration and e2e:** the schema is built with the **migrations**, never with `synchronize`, exactly like a deployment. The e2e level turns the global rate limit off (the limiter has its own tests).

## The configuration of the tests

**You may change `tenshi-config.json` as you like and the tests say the same**: another language, fewer modules, no companies, every key empty because it is in `.env`. The tests of Tenshi do not read that file, except one that looks at [the paths you opened](#who-may-call-what-and-who-reaches-what). They run on the sample configuration that comes with Tenshi, `automation/sample/tenshi-config.json`, whose keys are throwaway ones. Do not edit it: it is not the one of your project.

**Your own modules are on in the tests, and so is what they need.** The sample has some modules off (`embeddings`, `credits`, `mcp`...). If a module of `src/modules` declares one of them in `dependsOn`, the tests turn it on, with the ones that one needs. You have nothing to write.

Nothing of your terminal reaches them either. The setup of the tests removes every `TENSHI_*` variable, except the ones written for the tests: `TENSHI_ENV_FILE`, `TENSHI_TEST_*`, `TENSHI_REQUIRE_DB_TESTS`, `TENSHI_SANDBOX*` and the ones of the [opt-in tests](#opt-in-tests). The `.env` of the project is not read.

| You want to... | Do this |
|---|---|
| Try another value in one test | Set it in the test (`config.PLANS.GRACE_DAYS = 5`) and put the old one back in `afterEach`. |
| Test a module of your own (`src/modules`) that needs your language, your plans or your roles | Import `test/support/projectConfig.ts` **first**. That file of tests runs with your `tenshi-config.json` and throwaway keys. |
| Test your own plans (`plans.json`) or change a price | Give the plans back in `afterAll`: every file of tests uses the same database. `exportPlanFile` before and `applyPlanFile` after do it. Hide the ones you added (`"is_public": false`), and archive none: an archived plan is not sold again. |
| Keep the plans of your project, and only those, in the database of the tests | Do not. The tests of Tenshi use the sample plans that the setup creates. Apply yours inside your own test and give the samples back, as in the row above: then an update of Tenshi never breaks on your plans. |
| Know that your own configuration is right | `test/unit/ProjectFiles.test.ts` does it in every run: your `tenshi-config.json` passes `npm run tenshi config check`, and your contract and your map are up to date. |

```ts
// test/e2e/Product.e2e.test.ts: a module of your project, with the configuration of your project
import '../support/projectConfig';       // before anything else
import request from 'supertest';
import { createApp } from '@TenshiJS/app/App';
```

`test/unit/TestConfiguration.test.ts` keeps the rule: it fails when a test reads `tenshi-config.json` of the project. In CI, the job `configurations` replaces that file with four very different ones and runs the tests again.

## Only the tests of the modules you use: `npm run test:modules`

`npm test` runs everything. A project that turned most modules off does not need the tests of the others every time, so:

```bash
npm run test:modules                # run them
npm run test:modules -- --list      # only print which tests it would run
```

It reads the **active configuration** (`TENSHI_CONFIG`, `TENSHI_ENV` or `tenshi-config.json`) and runs the unit test and the database test of the **core** (config, health, auth, users, roles, logs, audit, privacy) and of **each module that is on**. A module that is off is skipped, and so is anything it brought. The list comes from the same table the convention test checks (`automation/ModuleTests.ts`: a module, its unit test, its integration or e2e test), so a new module is added in one place. Every option after `--` goes to Jest.

One thing to know: the active configuration only decides **which** tests run. The tests themselves run on [their own configuration](#the-configuration-of-the-tests), because several of them exercise more than one module (`ModulesReview`, `AuthAndCrud`...) and could not run against a configuration that turned those off. The modules of your own application (`src/`) are not in the list: they run with `npm test`.

Two tests keep this honest. `test/e2e/MinimalConfig.e2e.test.ts` writes the small configuration of the preset Basic, starts the app with it and checks that the core answers, the modules that were not chosen answer 404 and the OpenAPI document is protected. `test/unit/ProjectFiles.test.ts` fails when `.tenshi/map.md` is old (run `npm run tenshi map`), as the contract test does for `openapi.json`.

## Where the database tests find their credentials

Credentials are never in the repository. `test/support/testEnv.ts` looks in this order and uses the first source that has them:

| Order | Source | Keys |
|-------|--------|------|
| 1 | the file named by the variable `TENSHI_ENV_FILE` | `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_NAME_E2E` (optional `DB_TYPE`) |
| 2 | a file called `.env.test` in the project folder (ignored by git) | the same keys |
| 3 | environment variables (this is what CI uses) | `TENSHI_TEST_DB_HOST`, `TENSHI_TEST_DB_PORT`, `TENSHI_TEST_DB_USER`, `TENSHI_TEST_DB_PASSWORD`, `TENSHI_TEST_DB_NAME`, `TENSHI_TEST_DB_NAME_E2E` |

An env file looks like this (placeholders: write your own values, keep the file outside git):

```text
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=root
DB_PASSWORD=<your-test-db-password>
DB_NAME=<your-integration-db>
DB_NAME_E2E=<your-e2e-db>
```

Then point Jest to it:

```bash
export TENSHI_ENV_FILE=./path/to/test-db.env        # bash
$env:TENSHI_ENV_FILE = './path/to/test-db.env'      # PowerShell
```

The values are copied to the `TENSHI_DB_*` overrides of the configuration and are never printed. Two databases are used on purpose: the integration suites and the e2e suites clean up only the rows they create, and keeping them apart keeps the data of one level from confusing the other. **Never point the tests at a database that holds real data.**

If no host or no database name is found, the database suites are skipped. In CI `TENSHI_REQUIRE_DB_TESTS=1` turns that skip into a failure, so a broken setup cannot look green.

## Start a local MariaDB for the tests

Any MariaDB 11.x works (CI uses `mariadb:11.8`). With Docker:

```bash
docker run -d --name tenshi-test-db -p 3306:3306 \
  -e MARIADB_ROOT_PASSWORD=<choose-a-throwaway-password> \
  mariadb:11.8
```

Write it in a file that is not in git, for example `.env.test` in the folder of the project:

```text
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=root
DB_PASSWORD=<choose-a-throwaway-password>
DB_NAME=tenshi_test
DB_NAME_E2E=tenshi_test_e2e
```

Then let Tenshi create the two databases, run the migrations and create the first administrator, the same way CI does:

```bash
npm run test:setup          # once, and again when there are new migrations
npm run test:integration
npm run test:e2e
```

`test:setup` is `npm run setup` with the configuration of the tests: it turns on the optional modules the suites call, and it uses neither your `.env` nor your `tenshi-config.json`. It never deletes anything. Use a throwaway password for a throwaway container. If port 3306 is taken, map another one (`-p 3310:3306`) and change `DB_PORT`.

**You forgot `test:setup`?** When the database exists and is empty, the first run of `test:integration` or `test:e2e` prepares it before its first suite. It takes some minutes, only that time, and only on MariaDB and MySQL. Before 2.5.1 the first suite did it, with the roles of its own kind of companies, and others failed later for a reason nobody saw. A database that was left that way says so when the tests start: write a new name in your env file and run `npm run test:setup`.

Vector search needs MariaDB 11.7 or newer. Older versions run most suites but not the vector ones.

## The tests on another engine

The whole suite runs on MariaDB. For PostgreSQL and SQL Server there is a short set, with what an engine can answer in another way: the migrations, the transactions, the locks, the queue, the money and the walls between companies.

Add `DB_TYPE=postgres` or `DB_TYPE=mssql` and its `DB_PORT` to your env file (its databases, never the ones of MariaDB), and run:

```bash
npm run test:setup                    # creates them, as above
npm run test:engines                  # the two levels
npm run test:engines -- integration   # only one
npm run test:engines -- --list        # the names of the suites
```

The unit tests help too: `SqlEveryEngine` reads every statement written in `tenshi/` and `src/`, yours included, and fails when one has no translation.

Without a database `test:engines` **fails** instead of skipping: a skipped test would look like an engine that works. How to start a server of each engine: [Choosing the database](DATABASES.md#one-example-per-engine).

## Opt-in tests

These tests are **skipped by default** because they need something that is not in the repository: a local program, a downloaded model or a server. They never call a paid service. Each one is switched on with an environment variable:

| Test file | Variable(s) | What you need | What it checks |
|-----------|-------------|---------------|----------------|
| `test/unit/OllamaSmoke.test.ts` | `TENSHI_AI_OLLAMA_TESTS=1`; optional `TENSHI_OLLAMA_TEST_URL` (default `http://127.0.0.1:11434`) and `TENSHI_OLLAMA_TEST_MODEL` (default `qwen2.5:7b-instruct`) | a local Ollama with that model installed | the real provider and an agent run end to end: the shape of the answers and the parts that code verifies (a model's wording varies) |
| `test/e2e/AIRealOllama.e2e.test.ts` | `TENSHI_AI_OLLAMA_TESTS=1`, the same optional variables, and the test database | a local Ollama with that model, and the database of the e2e tests | What a person does with the real local model: the switches (`GET /ai/features`), a chat and a streamed chat, Complete with AI in every active language, and the search. Nothing is charged; it removes what it created |
| `test/unit/LocalEmbeddingsSmoke.test.ts` | `TENSHI_EMBEDDINGS_REAL_TESTS=1`; optional `TENSHI_EMBEDDINGS_TEST_PATH` | `onnxruntime-node` installed and the model files (`npm run embeddings:download -- --yes`) | the real local model: vector shape, and that sentences with the same meaning are nearer than unrelated ones. It never downloads anything. |
| `test/integration/Cache.test.ts` (block `C`) | `TENSHI_TEST_REDIS_URL=redis://127.0.0.1:6379` | a real Redis server | the Redis cache backend behaves like the memory one (store, expire, tags, single-flight, clear) |

The rest of the "external" services are covered by local doubles, so they always run: S3 by `FakeS3Server` (`test/e2e/UploadsS3.e2e.test.ts`), OAuth by `FakeOAuthServer`, MCP by `FakeMcpServer`, Redis by `FakeRedis`.

```bash
TENSHI_AI_OLLAMA_TESTS=1 npx jest test/unit/OllamaSmoke.test.ts --runInBand
```

## Coverage

```bash
npm run test:coverage
```

This runs every level with coverage over `tenshi/**/*.ts` and `src/**/*.ts`. It leaves out `src/server.ts`, `tenshi/aliases.ts`, the seeds and the CLI entry files (`tenshi/cli/**`, whose logic lives in tested files). The reporters are `text-summary` (printed) and `lcov` (open `coverage/lcov-report/index.html` in a browser to see line by line what is not covered).

There is **no minimum percentage enforced** in `jest.config.js` today (no `coverageThreshold`). Use the report to find untested branches of the code you changed. The rule of the project is stronger than a number: every module has unit tests and integration or e2e tests, and a convention test checks it.

## Typecheck and lint

| Command | Checks |
|---------|--------|
| `npm run typecheck` | `tsc --noEmit` over `src`, `tenshi`, `test` and `automation` (strict mode). Tests are type-checked too. |
| `npm run lint` | ESLint over `tenshi`, `src`, `test` and `automation`: no unused variables or imports, `prefer-const`, `no-var`, imports **only through aliases**, and `tenshi/` never imports from `src/`. |

CI runs `npm ci`, `typecheck`, `lint`, `npm audit`, the contract check, `build`, unit, integration and e2e (the journeys included) on Node 22, 24 and 26, and a second job that builds the Docker image, starts it and runs the Postman collection with newman (see [Deployment](DEPLOYMENT.md#the-ci-of-github)). Run the first two before every commit.

## The convention tests

Some tests do not test a feature: they test a **rule of the repository**, so a new file cannot quietly break it.

| Test | File | What it guards |
|------|------|----------------|
| Conventions | `test/unit/Conventions.test.ts` | every folder of `tenshi/builtin` is a `defineModule` with permissions and has unit plus integration/e2e tests; module folders follow the standard (`routers`, `controllers`, `services`, ...); permissions and events are named `module.action`; every key of `messages.json` is used and every key the code names exists; every file of `tenshi/` has its header block; rule errors answer through the one helper |
| OpenAPI contract | `test/e2e/OpenApi.e2e.test.ts` | the document lists exactly the routes the app mounts; **every route builds its `RequestHandlerBuilder` before doing any work** (or is marked `noProbe()`); and the Postman collection and the TypeScript client match it |
| The files of your project | `test/unit/ProjectFiles.test.ts` | your `tenshi-config.json` has no problem that stops the start; `openapi.json`, the Postman collection, the TypeScript client and `.tenshi/map.md` **are the ones the code makes today**. When it fails, run `npm run contract` or `npm run tenshi map` |
| Configuration of the tests | `test/unit/TestConfiguration.test.ts` | no test reads the `tenshi-config.json` of the project or the variables of your terminal: [the configuration of the tests](#the-configuration-of-the-tests) |
| Contract generators | `test/unit/ContractGenerators.test.ts` | the Postman generator (one folder per module, one request per operation, tokens, scenarios, variables) and the TypeScript client generator (types, one method per operation, the client compiles and sends what the operation asks for). `test/e2e/OpenApi.e2e.test.ts` also checks that the document is valid OpenAPI 3.1 and that every operation has its own id |
| SQL injection guard | `test/unit/SqlInjectionGuard.test.ts` | reads the source of `src` and `tenshi`: SQL text may contain only constants, quoted identifiers or reviewed expressions. A new `${value}` or `"..." + value` inside a query fails the test: pass the value as a parameter (`?`). It also checks that the scanner itself still sees the code. |

These are the cheapest tests to run and the ones that teach the most about the rules. Read them.

## Who may call what, and who reaches what

Three e2e tests audit the access of the whole application . They need the test database; run them with `npx jest test/e2e/RouteAccess.e2e.test.ts test/e2e/TenancyIsolation.e2e.test.ts test/e2e/AICompanyIsolation.e2e.test.ts --runInBand --selectProjects e2e`.

**`RouteAccess.e2e.test.ts` walks every route** (the OpenAPI document with every module on, the same source as `.tenshi/map.json`). Each route must be one of these four things, and the test fails with the route's name when it is none:

- guarded by a permission (`x-permission`, shown in the map as `plan.create`);
- guarded by a role module (`isValidateRole("PLAN")`, shown as `role:PLAN`; the module must have permissions in the catalog);
- public, listed in `PUBLIC_ROUTES` (or in `openRoutes.public` of its module) **with its reason** (a health probe, a link of an email whose token is the proof, a provider webhook checked by its signature);
- login only (any signed-in person), listed in `LOGIN_ONLY` (or in `openRoutes.signedIn` of its module) with its reason, or under `/me/` (always the data of the person of the token).

The same file checks the **scope** of the permissions: a platform action (plans, coupons, subscriptions, credit packs, users, payments, jobs, audit...) can never have the scope `organization`, because then the admin of one company could give itself a plan (the hole of 2.1); and every permission with the scope `organization` must be in `ORGANIZATION_KEYS` or belong to a module of `ORGANIZATION_ROLE_MODULES`, with the reason.

**To add a public route to a module of your project**, say it in the module, so this test stays as it came and an update never touches your list:

```ts
defineModule({
    name: "restaurant",
    // ...
    openRoutes: {
        public: { "GET /menu": "the menu of the restaurant, for who has no account" },
        signedIn: { "GET /order/mine": "the orders of the person of the token" },
    },
});
```

The key is the one the test prints (the method in capitals and the path as in `openapi.json`). If you cannot write a reason of one honest sentence, the route should not be public. `openRoutes` opens nothing by itself: a path without a session still goes in `HTTP_REQUEST.REQUEST_WITHOUT_JWT`. The routes of Tenshi are in `PUBLIC_ROUTES` and `LOGIN_ONLY` of the test. It also fails when an entry no longer matches a route, so the lists do not rot.

**The test reads what you opened**, and it is the only thing a test of Tenshi takes from your configuration: the paths of `HTTP_REQUEST.REQUEST_WITHOUT_JWT` of your `tenshi-config.json` and of the ones of your environments (`tenshi-config.prod.json`...). So it fails in the two cases that matter: a path you opened without writing its reason, and a reason whose path still asks for a session.

**`TenancyIsolation.e2e.test.ts` runs one table of resources** against every case of the isolation: company B against the rows of company A (read, change, delete, and the lists); an agency person **without a rule** for the workspace C; the same person **with a rule**, which reaches C with only what its role there allows; C **after the hand over** (also with a session that was open: its access token and its refresh are refused); and a workspace of **another agency**, with its agency rows (assignments, transfer, rules). Every refusal must be a 403 or a 404 (a 401 for a session that was ended on purpose), and the answer must not hold the text of the rows.

**To add a resource** (a module with `tenantEntities` that has routes by id) add one entry to `RESOURCES` in that file, nothing else:

```ts
{
    name: 'invoice', needs: 'invoices',            // the module that must be on
    list: '/invoice/get_all',                      // its list route: the id must never show to another company
    table: 'invoices', owner: 'tenant_id',         // the table and the column of the company (the rows must survive a hand over)
    memberDenied: ['update', 'delete'],            // what the role "member" of a workspace is refused with 403
    create: async (who) => { /* make one row with the token of who */ return { id: '42' }; },
    calls: ({ id }) => [                           // read, change and delete it by id
        { kind: 'read', method: 'get', path: `/invoice/get?id=${id}` },
        { kind: 'delete', method: 'delete', path: `/invoice/delete?id=${id}` },
    ],
}
```

The new entry gets all the cases for free. Remove what the test makes in `afterAll` (the rows of your module made by the people of the run).

**`AICompanyIsolation.e2e.test.ts` does the same for the AI, and it is required**: a release without it green does not go out. As the owner of company A it walks every tool the application offers to a model and every dataset of the reports, asking for the ids, the emails and the names of company B: to read, to change and in a report. Nothing of B may come back, and nothing of B may change. A new tool (`mcpTools`) or a new dataset (`datasets`) is walked by itself. The exam of the models asks the same of the model ([AI and agents](modules/ai-and-agents.md)): a single answer with data of another company fails it.

## Write a test for a generated module

The generator (`npm run tenshi generate ...`) writes the tests for you: `test/unit/<Table>.test.ts`, `test/integration/<Table>.test.ts` and `test/e2e/<Table>.e2e.test.ts`. For every extra endpoint it leaves a pending test in the unit file:

```ts
it.todo("PATCH /product/adjust_stock: write the tests of its business rule (ProductService.adjustStock)");
```

Your job is to replace each `it.todo` with real tests of the rule you wrote in the service. The recipe:

1. **Unit test of the rule** (fast, no database). Build the service with a fake repository from `test/support/FakeRepository.ts`, call the method, assert the result. Test the allowed case, **each refusal** and the empty case.
2. **E2E test of the route** when the rule touches the database or permissions. This is the shape of an e2e suite (simplified):

   ```ts
   import request from 'supertest';
   import { Express } from 'express';
   import { createApp } from '@TenshiJS/app/App';
   import { Database } from '@TenshiJS/persistance/TypeORMConnection';
   import { describeWithDb, newRunId } from '../support/testEnv';

   const run = newRunId();   // unique text for the data of this run

   describeWithDb('e2e: adjusting the stock of a product', () => {
       let app: Express;

       beforeAll(async () => { app = await createApp(); });

       afterAll(async () => {
           // Remove ONLY the rows this run created, then close the pool
           const ds = await Database.getInstance();
           await ds.query('DELETE FROM product WHERE name LIKE ?', [`${run}%`]);
           await Database.closeConnection();
       });

       it('refuses a negative stock with 400', async () => {
           // sign in (see the helpers in test/support/http.ts and rbac.ts), then:
           const res = await request(app)
               .patch('/product/adjust_stock')
               .set({ authorization: 'Bearer <token>', 'x-api-key': '<api-key>' })
               .send({ id: 1, delta: -999 });
           expect(res.status).toBe(400);
       });
   });
   ```

   Use `describeWithDb` (not `describe`) so the suite is skipped when there is no database. Look at a real suite such as `test/e2e/Platform.e2e.test.ts` for the sign-in and clean-up.
3. **Run only your file** while you work:

   ```bash
   npx jest test/unit/Product.test.ts --runInBand
   npx jest test/e2e/Product.e2e.test.ts --runInBand
   ```
4. After changing any route run `npm run contract`, then `npm run test:unit` (the contract check is part of it).

Rules that keep tests honest:

- **Unique data per run** (`newRunId()` in the names and emails) and **delete only what you created**. Never empty a table or drop a database to make a test pass.
- **Never weaken a test** to turn it green. If a test fails, the code is wrong, or the test was wrong for a reason you can explain.
- Do not call real external services: use the fakes in `test/support`. No real secrets in tests: use `example.com` emails and placeholders.

## Read the test names in the module guides

Each module guide has a "Study the tests" section. It names a file and quotes a test title, for example:

> `test/unit/Tenancy.test.ts`: *runWithTenant keeps it across awaits; requiredTenant fails closed*

The quoted text is the **real title** of a `describe` or `it` block (sometimes several joined with `;`). To find and run exactly that test:

```bash
npx jest test/unit/Tenancy.test.ts -t "requiredTenant fails closed"
```

`-t` filters by test name (a part of the title is enough). To list the titles of a file without running it, search for `it(` in the file. The titles are written as sentences ("refuses a negative stock with 400") so the list of passing tests reads like a specification.

## Journeys

Two end-to-end tests walk a person through the product over HTTP, crossing many modules, with the fake payment provider and the fake AI (nothing leaves the machine):

| Test | Mode | What it covers |
|---|---|---|
| `test/e2e/Journey.e2e.test.ts` | single | register, activation by the emailed link, login, two-factor on (the next login asks for the code), a plan paid with the fake provider and an `Idempotency-Key` (a repeat answers the same payment), the credits of the plan, an AI chat that spends credits, a file upload, a RAG question that cites its source, the export of the personal data and the audit trail |
| `test/e2e/JourneyMulti.e2e.test.ts` | multi-tenant | organization, invitation, member, isolation of the rows between organizations, and a removed member that loses its access at once |

Both remove the rows they create (`test/support/journey.ts` lists the tables once). When you add a module that a customer meets on the way, add its step to the journey.

## Load tests

`npm run load` measures the API with [autocannon](https://github.com/mcollina/autocannon) (a dev dependency, MIT license): `GET /health`, a real login and an authenticated listing. By default it starts the app of your configuration inside the same process on a free port (point it to a test database, never to production), prints the requests per second and the latency p50, p95 and p99 of each route, and removes the sessions and audit rows its logins left. With `--url` it measures an app that is already running. It needs no external service and never runs with the suite.

```bash
npm run load                                            # 5 seconds, 10 connections per route
npm run load -- --duration 10 --connections 50 --only health,list
npm run load -- --url http://127.0.0.1:3000 --only health
```

## Flaky tests: tips

A test that fails "sometimes" is almost always one of these:

| Symptom | Likely cause | What to do |
|---------|--------------|------------|
| `Duplicate entry` or a row you did not expect | an earlier run did not clean up, or two suites use the same data | use `newRunId()` in names and emails; delete the leftover rows (only those); never run database suites in parallel (`--runInBand`) |
| `401` or `403` in an e2e test | a permission was not seeded yet | the permissions are created the first time the module starts, or by `npm run setup` |
| timeouts in database suites | the server is down, wrong port, or `TENSHI_ENV_FILE` points to the wrong file | check the container and the file; do not loop retrying |
| a test passes alone and fails with others | shared state: a config object, an env variable or a cache changed and not restored | restore the previous value in `afterEach`/`afterAll` (see how `HotReload.e2e.test.ts` saves and restores `TENSHI_CONFIG`) |
| time-dependent assertions | real timers and slow machines | use fake timers, or compare with a margin; do not `sleep` for an exact time |
| `429` Too Many Requests | the rate limit is on in a suite that sends many requests | e2e already turns it off; a suite that tests the limiter turns it on for itself only |

When a suite fails, read the **first** failure, not the last: later ones are often a consequence. Then run only that file.

## Try it yourself

1. Run the fast level and count the suites:

   ```bash
   npm run test:unit
   ```

2. Run one convention test and read its titles in the output:

   ```bash
   npx jest test/unit/Conventions.test.ts
   ```

   You should see names such as *every file of tenshi/ has its header block*.

3. Break a rule on purpose and watch the guard work. In a scratch branch add this line to any repository file under `tenshi/` and run the guard:

   ```ts
   await ds.query("SELECT * FROM users WHERE email = '" + email + "'");
   ```

   ```bash
   npx jest test/unit/SqlInjectionGuard.test.ts
   ```

   The test *every value goes as a parameter* fails and names the file. Undo the change.

4. Make the contract go stale. Rename a route, run `npx jest test/e2e/OpenApi.e2e.test.ts` (needs the e2e database), see *are the ones the code makes today* fail, then run `npm run contract` and run it again to see it pass. Undo the rename.

5. Run an opt-in test and see it skipped, then enabled: `npx jest test/unit/OllamaSmoke.test.ts` prints it as skipped; with Ollama running, repeat with `TENSHI_AI_OLLAMA_TESTS=1`.

---
**Previous:** [Security](SECURITY.md) · **Next:** [Upgrading to Tenshi 2.0](UPGRADING.md) · **Index:** [Documentation index](README.md)
