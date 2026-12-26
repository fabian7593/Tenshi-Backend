# OpenAPI, Postman and the TypeScript client

> **Modules covered:** `openapi`
> **Level:** advanced  ·  **Reading time:** 17 min

## Contents

- [1. What it is and what it is for](#1-what-it-is-and-what-it-is-for)
- [2. A small, complete example](#2-a-small-complete-example)
- [3. How it works inside](#3-how-it-works-inside)
- [4. Why it was built this way](#4-why-it-was-built-this-way)
- [5. What it protects](#5-what-it-protects)
- [6. Study the tests](#6-study-the-tests)
- [7. For interviews](#7-for-interviews)
- [8. Try it yourself](#8-try-it-yourself)

## 1. What it is and what it is for

An API needs a **contract**: a document that says which routes exist, who may call them and what they send and return. Tenshi does not make you write it. It **reads your routes** and generates the contract: an OpenAPI 3.1 document (`/openapi.json`), a Swagger page to try it (`/docs`), a Postman collection and a typed TypeScript client for your front end.

The same idea is used to **create code**: `npm run tenshi generate ...` writes a whole module (entity, migration, service, routes, tests) from a short description, and then refreshes the contract.

## 2. A small, complete example

**1. The contract, live.** In development the document is open (no token needed):

```bash
curl http://localhost:3000/openapi.json
```

The top of the real answer (the application has 22 tags, one per module, and 174 paths with the default modules on):

```json
{
  "openapi": "3.1.0",
  "info": { "title": "Tenshi API", "version": "1.0.0", "description": "The API of Tenshi, generated from its routes (npm run openapi)" },
  "servers": [ { "url": "http://localhost:3000" } ],
  "tags": [
    { "name": "health", "description": "GET /health and GET /ready for load balancers and Docker" },
    { "name": "auth", "description": "Register, login, tokens, sessions, password recovery and 2FA" },
    { "name": "users", "description": "The accounts of the users and their profiles" }
  ]
}
```

Open `http://localhost:3000/docs` in a browser: it is Swagger UI, already pointing at `/openapi.json`. Here is one operation as the generator wrote it, from the file `openapi.json` of the repository (the admin adjustment of credits, see [AI credits](credits.md)):

```json
"/credits/wallets/{ownerType}/{ownerId}/adjust": {
  "post": {
    "operationId": "postCreditsWalletsByOwnerTypeByOwnerIdAdjust",
    "summary": "Add or remove credits by hand (a new row of the ledger, audited)",
    "tags": ["credits"],
    "parameters": [
      { "name": "ownerType", "in": "path", "required": true, "schema": { "type": "string" } },
      { "name": "ownerId", "in": "path", "required": true, "schema": { "type": "string" } },
      { "name": "Idempotency-Key", "in": "header", "required": true, "schema": { "type": "string" },
        "description": "Required: a new value per operation (a UUID). The same key again answers the first result; the same key with another body answers 422.",
        "example": "{{idempotency_key}}" }
    ],
    "requestBody": { "required": true, "content": { "application/json": {
      "schema": { "type": "object", "required": ["amount", "reason"],
                  "properties": { "amount": { "type": "integer" }, "reason": { "type": "string" } } },
      "example": { "amount": 100, "reason": "goodwill" } } } },
    "security": [ { "bearerAuth": [], "apiKeyAuth": [] } ],
    "responses": { "200": { "description": "Success", "...": "the Tenshi envelope" },
                   "400": { "$ref": "#/components/responses/Error400" }, "403": { "$ref": "#/components/responses/Error403" } },
    "x-permission": "credits.adjust"
  }
}
```

| Field | Where it came from |
|---|---|
| `operationId` | Built from the method and the path: unique, and it becomes the method name in the client. |
| `tags` | The **module** that owns the route (with the module's description). |
| `parameters` (path, query) | The path; the query names the route reads; headers from `describe()`. |
| `requestBody` | The DTO the route validates, or `describe({ body })`. |
| `security` | The public lists of the config (`REQUEST_WITHOUT_JWT`, `REQUEST_WITHOUT_API_KEY`) and `SERVER.VALIDATE_API_KEY`. |
| `x-permission` | The exact permission the route requires (`credits.adjust`). |
| `x-relation` | On a field of a row or of a body: the table it points to (`BarberService`), from the `@ManyToOne` of the entity. The generator of the web turns it into a list to choose by name. |
| `x-list` | On a field of a row or of a body: the list of the UDC its options come from (`PET_KIND`). A web asks for them with `GET /udc/options?type=PET_KIND`. A fixed list is an `enum`. |
| `x-rows` | On the schema of a row: whose the rows are, `organization` (each company has its own), `person` (each person has their own) or `organization_person` (both). It is there when the module declares it (`tenantEntities`, `personalEntities`), as the generator does. The generator of the web decides with it where a screen goes. |
| `x-multiline` | On a text without a short limit (a `text` column): a form shows a box of several lines. |
| `x-role-module` | When the route only says "role module X" (a custom action), the module is shown instead of guessing an action. |
| `responses` | The envelope of Tenshi for 200 and the shared errors of `statusResponse.json` (400, 401, 402, 403, 404, 429, 500). |

In **production** the endpoint is closed: `OPENAPI.PRODUCTION = "off"` (default) answers 404 with this body, even if you have a token:

```json
{
  "status": { "id": 8, "message": "Not Found", "http_code": 404 },
  "data": null,
  "info": "The API document is not served here (OPENAPI.PRODUCTION: \"protected\" serves it with a permission)"
}
```

With `"protected"` it needs a JWT, the API key and the permission `openapi.read` (the admin has it), and serves the **file** made by `npm run openapi`. Swagger UI is for development only.

**2. The other generated files.** One command regenerates all four:

```bash
npm run contract
```

| File | Made by | For |
|---|---|---|
| `openapi.json` | `npm run openapi` | Any tool that reads OpenAPI. Always the **whole** application (every module on). |
| `Tenshi.postman_collection.json` + `Tenshi.postman_environment.json` | `npm run postman` | Postman: one folder per module and one request per operation, with `Authorization: Bearer {{auth_jwt}}` and `x-api-key: {{secret_api_key}}`. The environment holds only `host` and the keys, empty. |
| `client/tenshi-client.ts` | `npm run client` | A typed client, one file, no dependencies. |

A request of the Postman collection looks like this (generated, never edited by hand):

```json
{
  "name": "POST /ai_credit_rate/add",
  "request": {
    "method": "POST",
    "header": [
      { "key": "Authorization", "value": "Bearer {{auth_jwt}}", "type": "text" },
      { "key": "x-api-key", "value": "{{secret_api_key}}", "type": "text" }
    ],
    "url": { "raw": "{{host}}/ai_credit_rate/add", "host": ["{{host}}"], "path": ["ai_credit_rate", "add"] },
    "body": { "mode": "raw", "raw": "{}", "options": { "raw": { "language": "json" } } }
  }
}
```

Special things Postman needs (a script that saves the token after login, a folder that runs 10 requests at once) go in `automation/postman-scenarios.json`, which is merged in on every generation.

Using the TypeScript client in your front end:

```ts
import { TenshiClient } from "./client/tenshi-client";

const api = new TenshiClient({
    baseUrl: "https://api.example.com",
    apiKey: "<your-api-key>",
    getToken: () => localStorage.getItem("access_token"),
});

// one method per operation; its type tells the params, headers and body
await api.postCreditsWalletsByOwnerTypeByOwnerIdAdjust({
    params: { ownerType: "user", ownerId: "<user-id>" },
    headers: { "Idempotency-Key": crypto.randomUUID() },
    body: { amount: 100, reason: "goodwill" },
});
```

A non-2xx answer throws `TenshiApiError` with `httpStatus` and `body`.

**3. The generator.** To create a new module, describe it and let Tenshi write it. Ask first what it would do (`--dry-run` writes nothing):

```bash
npm run tenshi -- generate module Invoice --tenant '--fields=number:string!,total:number,note:text?' --dry-run
```

```
would create src/entity/Invoice.ts
would create src/migrations/invoice/1795997883813-Invoice.ts
would create src/modules/invoice/dtos/InvoiceDTO.ts
would create src/modules/invoice/validations/InvoiceValidations.ts
would create src/modules/invoice/repositories/InvoiceRepository.ts
would create src/modules/invoice/services/InvoiceService.ts
would create src/modules/invoice/controllers/InvoiceController.ts
would create src/modules/invoice/routers/InvoiceRoutes.ts
would create src/modules/invoice/InvoiceModule.ts
would create test/unit/Invoice.test.ts
would create test/integration/Invoice.test.ts
would create test/e2e/Invoice.e2e.test.ts
would add Invoice to APP_MODULES in src/appModules.ts
would create src/modules/invoice/module.spec.json

Dry run: nothing was written.
```

Field syntax: `name:type`, with one of these ten types: `string`, `text`, `int`, `number`, `boolean`, `date`, `datetime`, `options`, `list`, `json` ([what each one keeps, and which one is for money](../core/modules-and-generator.md#the-types-of-a-field)); `?` = optional, `!` = unique inside each company or person ([how](../core/modules-and-generator.md#values-that-are-not-repeated)) (`number:string!` is a unique required string; a boolean is always true or false, so `paid:boolean?` is refused with a clear message). Without `--dry-run` it writes those files, **registers the module** in `src/appModules.ts`, runs `npm run contract` and runs the tests it wrote.

For several tables, relations and extra endpoints, write a **spec** (JSON, validated; the example is `automation/specs/examples/task-list.json`):

```json
{
    "module": "tasks",
    "description": "A list of tasks: lists that hold tasks",
    "tenant": false,
    "tables": [
        { "name": "TaskList", "fields": [ { "name": "title", "type": "string", "required": true, "unique": true }, "notes:text?" ] },
        { "name": "Task", "fields": [ { "name": "title", "type": "string", "required": true, "index": true },
                                      { "name": "done", "type": "boolean" }, { "name": "due_date", "type": "date", "required": false } ] }
    ],
    "relations": [ { "type": "one-to-many", "parent": "TaskList", "child": "Task", "field": "list_id", "required": true, "onDelete": "CASCADE" } ],
    "endpoints": [ { "table": "Task", "name": "complete", "method": "POST", "path": "complete", "description": "Mark a task as done",
                     "body": { "id": "int", "note": "string?" }, "response": { "id": "int", "done": "boolean" }, "audited": true } ]
}
```

A set of fixed values goes in a spec as `{ "name": "status", "type": "options", "options": ["pending", "ready"] }`, or short, `"status:options=pending/ready"`.

```bash
npm run tenshi -- generate -- --spec automation/specs/examples/task-list.json --dry-run
```

This plans 24 actions: for each of the two tables an entity, DTO, validations, repository, service, controller, routes and three test files; one migration for the whole module; the `defineModule` file; the registration; and `module.spec.json`. The extra endpoint `complete` is written with a **TODO** in the service that throws "not written yet" (answers 500 with a reference in the log) until you write the business rule.

Other commands: `generate entity <module> <Name>` (add a table to a module that exists, with `--belongs-to=<Table>` or `--many-to-many=<Table>`) and `generate endpoint <module> <Table> <name>` (add a route with a TODO). `npm run tenshi -- --help` lists everything.

> **On Windows PowerShell**, write the double dash between quotes: `npm run tenshi '--' generate ...`.

## 3. How it works inside

**The probe.** Every route of Tenshi starts the same way: it builds a `RequestHandler` with `RequestHandlerBuilder` (permission, required fields, DTO, credits, transaction) and only then calls the controller. To document a route, the generator **runs that route's Express handler with a made-up request** while a "probe" is on. `RequestHandlerBuilder.build()` sees the probe and throws `ProbeStop` carrying the handler it just built. Nothing after `build()` runs: no controller, no service, no database.

```mermaid
flowchart LR
    R[routes of every module] --> P[RouteProbe: run each handler with a fake request]
    P -->|ProbeStop with the built RequestHandler| C[RouteCollector]
    C -->|permission, body fields, response fields| B[OpenApiBuilder]
    E[EntitySchema: TypeORM columns] --> B
    D[describe notes] --> B
    B --> O[openapi.json]
    O --> M[postman_collection.json]
    O --> T[client/tenshi-client.ts]
```

- `RouteRegistry.ts` remembers each router with its module (the module becomes the **tag**) and the notes from `describe()`.
- `RouteCollector.ts` extracts the permission (exact: `requirePermission(...)`, or a generic controller method like `getAll` which means `<module>.get_all`), the shape of the body (it calls `entityFromPostBody()` with a body that records which keys are read) and the response (`entityToResponse(new Entity())`).
- `EntitySchema.ts` turns TypeORM column decorators into JSON Schema (required, nullable, length, inheritance), without touching the database.
- `OpenApiBuilder.ts` assembles the document.

**What you must do as a route author** (two rules):

1. **Build the `RequestHandlerBuilder` first**, before any work in the handler. A route that does work before `build()` would run it with a fake request.
2. **Mark protocol routes with `noProbe(handler)`** (the tus upload routes, `/openapi.json`, `/docs`, signed downloads) and document them with `describe()`:

```ts
this.describe("post", "/me/credits/packs/:id/purchase", {
    summary: "Buy a pack of AI credits",
    headers: IDEMPOTENCY_KEY_HEADERS,
    body: { type: "object", properties: { provider: { type: "string" }, payment_method_token: { type: "string" } } },
    example: { provider: "{{payment_provider}}", payment_method_token: "{{payment_method_token}}" },
});
```

`describe(method, path, { summary, description, path, body, noBody, query, paged, response, errors, example, contentType, headers })` fills in what the builder cannot know. Three of them keep a client made from the contract right:

- `paged: true` on a route that answers one page of a list with its own query: the document then has `page` and `size` with their limits, and `pagination` in the answer. Never write `page` and `size` by hand in `query`.
- `path: { id: { type: "integer" } }` gives the schema of a parameter of the path. A name of the path is documented only there: one that is also in `query` is left out of the query.
- `errors: [402]` adds the answers that only the code of the route knows (here, no seat left in the plan). A route with `.spendQuota(metric)` needs nothing: its 402 and the name of the limit (`x-plan-limit`) are written by themselves.

**The probe never runs in production.** With `SERVER.IS_DEBUGGING` off, `GET /openapi.json` serves the **file** made by `npm run openapi` (`OPENAPI.FILE`), filtered to the modules that are mounted and on. Without the file the answer is 404 with `OPENAPI_FILE_MISSING`, which says how to make it. The Dockerfile copies `openapi.json` into the image. As defense in depth, while a probe is running `assertNotProbing()` makes the doors to the outside fail with `ProbeBlockedError`: opening the database, transactions, payment provider calls, OAuth fetches, AI HTTP calls, sending email and delivering webhooks.

**Keeping files in sync.** `npm run contract -- --check` writes nothing and fails if a generated file is old. The same check is a test (`test/e2e/OpenApi.e2e.test.ts`): if you add a route and forget to run `npm run contract`, a test fails. That is intentional.

**Why 174 paths live and more in the file?** The live document describes what is **mounted and on** (a module that is off is not there, and routes that need another module are hidden); `npm run openapi` writes the **complete** application with every module on.

**Configuration** (`OPENAPI`, hot-reloaded; see [CONFIGURATION](../CONFIGURATION.md)):

| Key | Default | Meaning |
|---|---|---|
| `MODULES.openapi` | `true` | Off: `/openapi.json` and `/docs` answer 404. |
| `OPENAPI.PRODUCTION` | `"off"` | `"off"` (404) or `"protected"` (JWT + API key + `openapi.read`). Development is always open. |
| `OPENAPI.FILE` | `"openapi.json"` | The file served in production. |
| `OPENAPI.TITLE` / `VERSION` / `DESCRIPTION` | company name / `"1.0.0"` / text | The `info` block. |

`swagger-ui-dist` is an **optional dependency** ([ADR 0020](../adr/0020-optional-dependencies.md)): without it `/docs` answers 404 with the reason and `/openapi.json` still works. Only three files of it plus our own `swagger-initializer.js` are served, from the same server, so the Content-Security-Policy of helmet does not need loosening.

**Generator internals.** `automation/Tenshi.ts` is the single entry point; `automation/GenerateCommand.ts` and `automation/ModuleGenerator.ts` plan the files (pure functions: planning twice gives the same files), and writing **never overwrites**: an existing file is reported as `kept`. The generated code carries anchors (`// tenshi:endpoints`, `// tenshi:actions`...) that `generate entity` and `generate endpoint` use to edit it later. `module.spec.json` remembers the tables of a generated module. The generator lives in `automation/` (a development tool run with ts-node), not in `tenshi/`.

**Examples (2.1).** Every operation of the document carries an example of its request body and of its `200` answer (and every error component one of its envelope), so a web can run a mock backend and contract tests from the document alone. A route says what it sends with `describe({ example, responseExample })`; when it does not, the example is made from the schemas (texts as `<field>`, numbers `0`, the first value of an enum). A test fails when an operation has no example.

**The convention of the lists (2.1).** Every `get_all` of the core takes `sort` (one column of a list the entity declares, never a free column), `order` (`asc` or `desc`), `q` (a text searched in the columns the entity declares) and its simple filters (`?status=active`, `?created_date_from=2026-01-01&created_date_to=2026-01-31`), next to `page` and `size`; the answer keeps its 2.0 shape and its `pagination.total`. Something the list does not allow (a `sort` that is not one of its columns, a bad `order`, a filter value that does not fit) is **ignored**, as in 2.0, and named in a `Warning: 299 - "unknown sort ignored"` header (and in the debug log); it is never used in the query. A list is declared with `defineListSpec({ sort, search, filters })` and `RequestHandlerBuilder.setListQuery(spec)` (a route with its own query uses `describe({ list })` and `listQueryOf`); every value reaches the database as a parameter and every column comes from the spec. A filter only **narrows** what the route already allows: over a column the route limits (`user_id` for a role with its own rows only), both conditions hold, so `?user_id=<somebody else>` finds nothing. The document shows the parameters of each list (with the allowed `sort` values as an `enum`) on its GET routes only: a router that gives the same spec to every handler (the invitations, the members) never documents filters on its POST, PUT or DELETE routes, and `npm run tenshi generate` writes a `<ENTITY>_LIST` for each new entity. The specs of the core are in `tenshi/generics/CoreListSpecs.ts`.

**Columns of another table in a list (2.1).** A list that runs its own query (`applyListQuery` with a TypeORM query builder, or `listSql`) can search, filter and sort by columns of another table. The spec declares the table once, `joins: { person: { table: "users", from: "user_id", to: "id", skipDeleted: true } }` (`to` defaults to `id`; `skipDeleted` makes a deleted row count as no row, so its columns are `null`), and then names the columns as `"person.first_name"` in `search`, `filters` and `sort`. `sortBy: { name: ["person.first_name", "person.last_name"] }` lets one `sort` name (`?sort=name`) stand for several columns, in the direction of `order`. `defineListSpec` checks every name, and a column of an alias that is not declared throws. `applyListQuery` adds the LEFT JOIN once, only when the query uses it (a list that also shows the joined columns calls `ensureListJoin` first). The join must reach one row per row of the list (a key such as `users.id`). Lists that go through the generic repository (`find`) do not use it. The members of an organization are the example: `MEMBER_LIST` and `OrganizationMemberRepository.listWithPeople`.


### 3.1 Typed answers: `namedSchema`

`describe(method, path, { query, queryRequired })` documents the query parameters of a route: `query` gives the schema of each one and `queryRequired` lists the names that are required (the others are optional); `openapi.json` marks them `required: true`. Example: `GET /auth/oauth/:provider/start` requires `client_state`.

`describe(method, path, { response, responseExample })` says what `data` is. For an answer that several routes share, register it once: `const MEMBER = namedSchema("OrganizationMember", { type: "object", required: [...], properties: {...} })` (`tenshi/openapi/NamedSchemas.ts`) and use the returned `$ref` where the schema goes. The document keeps in `components.schemas` only the schemas some route points to (so a module that is off leaves nothing), and registering a name twice with another definition stops the start. A generated client then gets real types instead of `unknown`. The schemas of the organizations are in `tenshi/builtin/organization/OrganizationSchemas.ts` and those of billing in `tenshi/builtin/billing/BillingSchemas.ts`; `test/e2e/ContractResponsesOrganizations.e2e.test.ts` and `test/e2e/ContractResponsesBilling.e2e.test.ts` compare real answers with them (`test/support/schemaCheck.ts`). Money is an integer in minor units with a `..._display` text; a date is an ISO 8601 text or `null`.

### 3.2 The request body of every route

A route that reads a body says what it is, in its router: `describe("post", path, { body, example })` with the fields, their `type`, the `required` list, `enum`, `minimum` / `maxLength` and the rest of the limits, and one `example`. An optional text that may be empty is `type: ["string", "null"]` (OpenAPI 3.1; `nullable` does not exist there). A POST, PUT or PATCH that reads **no** body (a `cancel`, an `archive`, the action of an id in the path) says `noBody: true` and the operation has no `requestBody`: without it the builder would document "any object", and a generated client would let the caller send anything.

`test/e2e/ContractRequestBodies.e2e.test.ts` walks the document and fails when a route leaves its body as "any object" (no properties, no reference), when a property of a body says no type, when `nullable` appears, or when a body has no example. The only bodies that stay free are in `GENERIC_ALLOWED` of that test, each with its reason: the preferences (`PUT /me/preferences`: the keys are the definitions of the project) and the webhook of a payment provider (the shape is the provider's). The bodies of the billing, credits and organization routes live next to their answers in `BillingSchemas.ts`, `CreditSchemas.ts` and `OrganizationSchemas.ts`.

## 4. Why it was built this way

**Decision: the contract is generated from the code** (the probe) instead of annotations or a hand-written file. See [ADR 0017](../adr/0017-contract-generated-from-code.md).

- *Discarded:* writing `@ApiProperty` decorators or a YAML next to each route (two places that drift apart), or rewriting every route in a declarative DSL.
- *Accepted cost:* the probe runs real route code up to `build()`, so authors must follow rule 1; a 1-second timeout, `noProbe()`, and a test that finds routes that could not be probed reduce the risk. Routes that read the body inside the controller have no schema unless you add `describe()`.

**Decision: the probe is off in production.** Running route code to describe the API is fine in development, but a production server serves a file produced at build time. A fake request must never reach a database or a provider.

**Decision: Postman and the client come from the OpenAPI**, not from the routes again. One source, three outputs; a test checks that every operation is in Postman and every Postman request lands on an operation. *Discarded:* a hand-edited collection (it was always out of date). The TypeScript client is ~60 KB and generated by a small own script: no new dependency.

**Decision: generator first.** A new module is produced by `npm run tenshi generate`, then adapted. Every module then has the same shape (permissions with `grantTo`, audited actions, an idempotent migration, three kinds of tests), and the code reviews look at business rules, not at boilerplate. See [ADR 0019](../adr/0019-generator-first.md) and [Modules and the generator](../core/modules-and-generator.md).

**Decision: only publish a permission when it is exact.** For custom actions the document shows the role module and no guessed action: a wrong permission in the docs is worse than none.

## 5. What it protects

- **Documentation that lies:** it comes from the same declarations the server enforces (permission, DTO, required fields), and a test fails when the files are stale.
- **Leaking the API surface:** closed by default in production; the protected mode needs three credentials.
- **Side effects while documenting:** the probe is stopped at `build()`, has a timeout, and the doors to database, providers, OAuth, AI, email and webhooks are closed while it runs (`ProbeBlockedError`).
- **Weakening the page security:** Swagger UI files are served from the same origin, so the CSP does not need `unsafe-inline` or other hosts; `/docs/package.json` and path tricks answer 404.
- **Secrets in generated files:** the Postman environment has only empty keys and `host`; `init` and the generator never accept secrets as arguments.
- **Overwriting your work:** the generator never overwrites a file; edits to existing files happen only at declared anchors, and it checks they exist **before** writing anything.
- **Bad specs:** the spec is validated and every mistake is reported together with the key that has it (names that collide, relations that cannot work, names longer than MariaDB takes).

## 6. Study the tests

| File | What to look for |
|---|---|
| `test/e2e/OpenApi.e2e.test.ts` | `development: the document is open ... valid OpenAPI 3.1`; `production, off (the default): the document and the Swagger UI answer 404, even with a token`; `production, protected: it needs a token, the API key and the permission openapi.read`; `has every route the app mounts, and only those`; `convention: every route builds its RequestHandlerBuilder before any work, or is marked noProbe()`; `a route that writes to the database or calls a provider before building its handler does neither while it is probed`; `production never probes: it serves the file of npm run openapi`; `describe('the generated files')`. |
| `test/unit/OpenApiProbe.test.ts` | `stops a route at build() and returns what it declared`; `never runs a handler marked with noProbe()`; `gives up on a handler that never answers`; `while a route is probed, the doors to the transactions, the providers and the email are closed`. |
| `test/unit/OpenApiBuilder.test.ts` | `is OpenAPI 3.1 and validates against the official schema`; `documents the generic CRUD from the DTO: permission, query, body, answer`; `gives every operation its own id`. |
| `test/unit/ContractGenerators.test.ts` | `describe('postmanFromOpenApi')`; `describe('the TypeScript client generator')` (`compiles with the options of the project`); `describe('TenshiClient ...with a fake fetch')` (`throws TenshiApiError with the status and the body when the answer is not 2xx`). |
| `test/unit/ModuleGenerator.test.ts` | `describe('parseFields')`; `describe('planModule')` (`plans the twelve files`); `writes the files and keeps the ones that exist`. |
| `test/unit/Spec.test.ts`, `test/unit/SpecPlan.test.ts` | `parseSpec`: `the mistakes are reported together`; `planFeature` for a spec with 1-N and N-N relations; `a dry run says what it would do and writes nothing`. |
| `test/e2e/ModuleGenerator.e2e.test.ts`, `test/e2e/SpecGenerator.e2e.test.ts` | They generate a real module in a temporary folder, compile its files, run its migration twice, check its routes in the OpenAPI document and run the tests it wrote. |

## 7. For interviews

**Q:** How does Tenshi produce its OpenAPI document without annotations?
**A:** It runs each route's handler with a fake request until `RequestHandlerBuilder.build()` throws a special `ProbeStop` carrying the handler the route configured. From that it reads the permission, required fields and DTO, and from the TypeORM entity it reads the column types. Nothing after `build()` runs, so no database or service is touched.

**Q:** Why not just write the OpenAPI file by hand, or use decorators?
**A:** Two sources of truth drift apart. Generating from the declarations the server already enforces keeps the docs honest, and a test fails if the generated files are out of date.

**Q:** Is it safe to expose `/openapi.json` in production?
**A:** By default it answers 404. In `protected` mode it needs a JWT, the API key and a permission, and it serves a file generated at build time, never running the probe in production.

**Q:** What does the generator give you and what does it leave to you?
**A:** It writes the boring 12 files (entity, idempotent migration, DTO, service, controller, routes, module definition with permissions and audit actions, and three test files) and registers the module. Extra endpoints come with a `TODO` that fails loudly until you write the rule. It never overwrites existing files.

**Q:** Why generate a typed client?
**A:** The front end gets a method per operation with typed params, headers and body, so a renamed field or a missing header is a compile error instead of a runtime bug.

## 8. Try it yourself

1. See what the generator would do, writing nothing:

```bash
npm run tenshi -- generate module Invoice --tenant '--fields=number:string!,total:number,note:text?' --dry-run
```

Observe the 12 `would create` lines for the module, the line that registers it in `src/appModules.ts`, and the final `Dry run: nothing was written.`

2. Check that the generated contract files are current (this test needs the test database, see [TESTING](../TESTING.md)):

```bash
npx jest test/e2e/OpenApi.e2e.test.ts --runInBand -t "generated files"
```

Observe `are the ones the code makes today (run npm run contract when this fails)`. Then start the app in development and open `http://localhost:3000/docs`.

---
**Previous:** [Uploads (tus), files and imports](uploads.md) · **Next:** [Audit and logs](audit-and-logs.md) · **Index:** [Documentation index](../README.md)
