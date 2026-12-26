# Layers and a request from end to end

> **Modules covered:** `core`
> **Level:** basic  ·  **Reading time:** 14 min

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

Every request in Tenshi walks the same road: **routes → controller → `RequestHandlerBuilder` → `GenericService` → `GenericRepository` → adapter**. Each layer does one job, so you can read any module the same way.

Most CRUD code is not written by hand. The route *declares* what it needs (role, required fields, filters) and the generic classes do the work. You only write code for what is special.

## 2. A small, complete example

We use the built-in `udc` module (simple lists such as reasons or categories). Its permissions belong to the role module `UNIT_DYNAMIC_CENTRAL`. We call it with the super admin token, so the request is allowed.

**Create a row**

```bash
curl -X POST http://localhost:3000/udc/add \
  -H "Authorization: Bearer {{token}}" \
  -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "code": "docs-w5-mx2iahn1-u1", "name": "Reason one", "value1": "v1", "type": "CATEGORY" }'
```

Real response (HTTP 200):

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 1788,
    "code": "docs-w5-mx2iahn1-u1",
    "name": "Reason one",
    "type": "CATEGORY",
    "father_code": null,
    "description": null,
    "value1": "v1",
    "value2": null,
    "country_iso_code": null,
    "metadata": null,
    "created_date": "2026-11-30T00:04:45.000Z",
    "updated_date": null,
    "user_id": "7e4d560b-5d2a-4fde-8965-f499f36e1ebf",
    "user_updated_id": null
  },
  "info": "Insert Entry Successful"
}
```

| Field | Meaning |
|---|---|
| `status.id` / `message` / `http_code` | The same envelope in every answer. `id` 1 is success. |
| `data` | What the DTO's `entityToResponse` returns (here, the saved row). |
| `data.id` | Created by the database. |
| `data.user_id` | **Not** read from the body: the controller sets it from the JWT (`setUserId`). |
| `data.created_date` / `updated_date` | Filled by the entity. `updated_date` is `null` until the first edit. |
| `info` | A human text from `messages.json` (`Insert Entry Successful`). |

**Read it back** (`GET /udc/get?id=1788`) gives the same `data` and `"info": "Get Entry Successful"`. **A list** (`GET /udc/get_all?code=docs-w5-mx2iahn1-u1`) gives `data` as an array, `"info": "Get Entries Successful"` and a `pagination` block:

```json
"pagination": { "total": 1, "page": 1, "size": 50, "total_pages": 1 }
```

`pagination` only appears in lists. `size` defaults to 50.

**The error envelope** has the same shape, with `data: null`. These are real answers of the same module:

| Request | HTTP | `status` | `info` |
|---|---|---|---|
| `POST /udc/add` without `name` and `value1` | 400 | `{ "id": 6, "message": "Validations Error", "http_code": 400 }` | `Missed Required Fields` |
| A public route without `x-api-key` (a private one checks the session first) | 400 | `{ "id": 6, "message": "Validations Error", "http_code": 400 }` | `Missed Required Header` |
| A private route without the `Authorization` header (no session) | 401 | `{ "id": 4, "message": "Unauthorized", "http_code": 401 }` | `You are not signed in: sign in and send the access token in the Authorization header` |
| A private route with a token that is not valid or has expired | 401 | `{ "id": 4, "message": "Unauthorized", "http_code": 401 }` | `Your session is not valid or has expired: sign in again, or renew it with the refresh token` |
| `GET /udc/get?id=999999999` | 404 | `{ "id": 8, "message": "Not Found", "http_code": 404 }` | `Entry doesn't exists` |
| `POST /udc/add` by a `CUSTOMER` (no permission) | 403 | `{ "id": 9, "message": "Forbidden", "http_code": 403 }` | `This user is not authorized to perform this function` |

The full 403 body:

```json
{
  "status": { "id": 9, "message": "Forbidden", "http_code": 403 },
  "data": null,
  "info": "This user is not authorized to perform this function"
}
```

A server error answers a generic message and an **error reference**; the real details (masked) go only to the log under the same reference. A duplicated `code` does not leak the SQL text: the client gets a curated answer (see the tests).

## 3. How it works inside

```mermaid
flowchart TD
    C[Client] --> MW["Middlewares<br/>request id, CORS, maintenance, JSON, helmet,<br/>rate limit, JWT + API key"]
    MW --> R["Routes<br/>UdcRoutes extends GenericRoutes"]
    R --> B["RequestHandlerBuilder<br/>declares the rules, build()"]
    B --> CT["Controller<br/>GenericController"]
    CT --> S["GenericService<br/>role, required fields, regex, catch errors"]
    S --> RP["GenericRepository<br/>scope, tenant, transaction"]
    RP --> A["Adapter<br/>TypeORM / MariaDB"]
    A --> DB[(Database)]
    CT -. "events after commit" .-> EB[EventBus]
```

Step by step for `POST /udc/add`:

1. **Middlewares** (`tenshi/app/App.ts`). In order: request id, CORS, `/health` and `/ready`, maintenance, JSON body, helmet, rate limit, `StartMiddleware` (JWT and API key, puts `jwtData` in `res.locals`), logging. A private route without its headers stops here with 400.
2. **Route** (`tenshi/builtin/udc/routers/UdcRoutes.ts`). The router class extends `GenericRoutes`. The handler **builds the `RequestHandler` first**, then calls the controller:

   ```ts
   const requestHandler : RequestHandler =
           new RequestHandlerBuilder(res,req)
           .setAdapter(new UdcDTO(req))
           .setMethod("insertUdc")
           .setRequiredFiles(requiredBodyList)
           .isValidateRole("UNIT_DYNAMIC_CENTRAL")
           .build();

   this.getController().insert(requestHandler);
   ```

   The builder (`tenshi/generics/RequestHandler/RequestHandlerBuilder.ts`) is a plain chain: role module, required fields, regex, filters, logical delete, `transactional()`, `requirePermission()`, `requireCredits()`... Building first matters: the OpenAPI generator stops at `build()` to read what the route declared.
3. **Controller** (`GenericController.insert`). It runs inside `runRequestTransaction` (a no-op unless the route is `.transactional()`), asks the service to check things, and only then does the work.
4. **Service** (`GenericService.insertService`). Checks, in this order: the role has the permission (`validateRole`, 403), the dynamic owner rule, required fields (400), regex (400). Then it runs the work. Any exception ends in `generalError`: a safe 500, never an unhandled rejection.
5. **Controller work.** Sets `user_id` from the JWT, calls `repository.add(body)`, publishes `entity.created` through the service (`notifyCreated`) and answers with `httpExec.successAction(...)`.
6. **Repository** (`GenericRepository.add`). The only layer that talks to the database. It waits for the connection (`ready()`), uses the **transaction in course** if there is one, and fills the tenant column in multi-tenant mode.
7. **Adapter.** TypeORM over the engine of `DB.TYPE` ([Choosing the database](../DATABASES.md)). Raw SQL goes through `DBPersistanceFactory` adapters.
8. **Event.** `entity.created` is delivered to subscribers (the audit writes a row). Inside a transaction it waits for the commit.

The same road for an update:

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant MW as Middlewares
    participant R as UdcRoutes
    participant CT as GenericController
    participant S as GenericService
    participant RP as GenericRepository
    participant DB as MariaDB
    C->>MW: PUT /udc/edit?id=7
    MW->>R: res.locals = jwtData, httpExec, validation
    R->>R: RequestHandlerBuilder.build()
    R->>CT: update(requestHandler)
    CT->>S: updateService(...)
    S->>S: permission, regex, id in the query
    CT->>RP: updateWithChanges(7, body, scope)
    RP->>DB: SELECT inside the scope, then UPDATE
    DB-->>RP: row, or nothing
    RP-->>CT: before and after, or null
    CT-->>C: 200 data, or 404 when null
```

**Configuration** (see [CONFIGURATION.md](../CONFIGURATION.md)): `SERVER.SECRET_API_KEY` and `HTTP_REQUEST.REQUEST_WITHOUT_JWT` (public routes), `SERVER.RATE_LIMIT`, `UDC.TYPES` (valid `type` values), `DB.TRANSACTION_RETRIES` (default 2) and `DB.TRANSACTION_RETRY_DELAY_MS` (default 50).

**Permissions.** `isValidateRole("UNIT_DYNAMIC_CENTRAL")` plus the controller method (`insert`, `update`, `delete`, `getById`, `getAll`) become the key `unit_dynamic_central.<action>` (for example `unit_dynamic_central.get_all`). The module declares them in `UdcModule.ts`; the admin gets them when they are first seeded. Details in [Roles and permissions](../modules/roles-and-permissions.md).

**Routes of the generic CRUD.** `/get`, `/get_all`, `/add`, `/edit`, `/delete`, plus the bulk routes `/add_multiple`, `/edit_multiple`, `/edit_multiple_by_ids`, `/delete_multiple`.

## 4. Why it was built this way

- **Declare, do not code.** A route lists *what* it needs; the same checks run the same way everywhere. A junior can read the API from one file. The cost: you must learn the builder's vocabulary.
- **Layers with one job.** Only the repository touches the database, only the service turns errors into safe answers. A route never builds SQL.
- **Build the handler first.** The OpenAPI contract is generated by running each route until `build()` (a "probe"), so no route is described by hand. See [OpenAPI, Postman and the TypeScript client](../modules/openapi-and-generator.md) and [ADR 0017](../adr/0017-contract-generated-from-code.md). The cost is a rule: do no real work before `build()`.
- **Ambient transactions.** The repository joins the transaction in course, so generic methods take part without receiving a manager. See [ADR 0009](../adr/0009-ambient-transactions-and-savepoints.md) and [Transactions and concurrency](transactions-and-concurrency.md).
- **Same envelope everywhere.** One shape for success and error means one client parser.

The discarded alternative was one controller per entity with hand-written checks: more freedom, but every module drifts and every check can be forgotten. See also [ADR 0001](../adr/0001-framework-and-app-split.md) and the [architecture overview](../ARCHITECTURE.md).

## 5. What it protects

- **No identity, no entry.** The JWT and the API key are checked in one middleware, so a new route cannot forget them. A role-validated route is refused without JWT.
- **Mass assignment.** The DTO's `entityFromPostBody` chooses which body fields reach the entity; `user_id` always comes from the token.
- **Rows of other users.** Updates and deletes accept a *scope* (`where`): changing the `id` in the URL cannot reach a row outside it. The answer is 404 or 403, never the other user's data.
- **Information leaks.** A server error returns a generic text and a reference. Bulk routes report per-item errors without database text.
- **Common mistakes avoided:** doing work before `build()`; writing SQL in a controller (the rule is in [Conventions](../CONVENTIONS.md)); forgetting the tenant filter (the repository adds it).

## 6. Study the tests

| File | What to look for |
|---|---|
| `test/e2e/AuthAndCrud.e2e.test.ts` | `describeWithDb('e2e: register, activate, login, CRUD, refresh, logout and security cases')`: `the super admin does CRUD and bulk operations on the sample UDC module` (the exact road of this guide), `Another customer cannot read, change or delete those rows` (403), and the duplicated code that must not leak SQL. |
| `test/unit/GenericController.test.ts` | `GenericController + GenericService`: `refuses a role-validated route without JWT`, `sets the owner from the JWT when inserting`, `Update only reaches rows inside the scope of the route filters (404 otherwise)`, `a callback that throws ends in a generic 500, never in an unhandled rejection`. |
| `test/integration/GenericRepository.test.ts` | `Update changes a row inside the scope and refuses one outside it`, `removeByOptions refuses to delete without conditions`, `the connection is a singleton, also for concurrent callers`. |
| `test/unit/Architecture.test.ts` | `nothing in tenshi/ imports from src/...`: the framework never depends on the application. |
| `test/unit/OpenApiProbe.test.ts` | The probe that reads the route up to `build()`. |

## 7. For interviews

**Q:** Why do you have a service layer between the controller and the repository?
**A:** The service runs the checks (role, owner, required fields, regex) *before* the work and turns every exception into a safe answer. The controller only orchestrates; the repository only talks to the database. Each can change without the others.

**Q:** What does the Builder pattern give you here?
**A:** `RequestHandlerBuilder` lets a route declare what it needs in a readable chain. Most settings are optional, so a constructor with 15 parameters would be unreadable. It also lets a tool (the OpenAPI probe) read the declaration without running the work.

**Q:** A user changes `?id=` in an edit request to another user's row. What happens?
**A:** The repository updates inside a *scope* (the route's filters plus the owner condition), so the row is not found and the answer is 404/403. The id alone never grants access.

**Q:** Where do transactions start in a request?
**A:** A route that calls `.transactional()` is wrapped in one database transaction by the controller. Any repository used during the work joins it. Errors (HTTP 400 or more, or an exception) roll back; events wait for the commit.

**Q:** Why does a request without a session answer 401, and one without the API key 400?
**A:** No session, an expired one or a revoked one is the same problem for a client: it must sign in (or renew the session with the refresh token), so all of them are a `401` that says so. A missing `x-api-key` is a mistake of the client itself, a validation problem (`400 Missed Required Header`).

## 8. Try it yourself

1. Start the app (`npm run dev`, with the database configured, see [Getting started](../GETTING-STARTED.md)), log in as the super admin and run the `curl` of section 2. Change `type` to `NOPE`: you get a 400 (`UDC_TYPE_UNKNOWN`) that points to `GET /udc/types`.
2. Run the unit test that proves the layers without a database:

   ```bash
   npx jest test/unit/GenericController.test.ts --coverage=false
   ```

   Observe the test `Update only reaches rows inside the scope of the route filters (404 otherwise)`: the scope is what protects other users' rows.
3. Open `tenshi/builtin/udc/routers/UdcRoutes.ts` and find the `delete` route: it adds `setDynamicRoleValidationByEntityField`, the owner rule.

---
**Previous:** [Learning path](../LEARNING-PATH.md) · **Next:** [Modules and the generator](modules-and-generator.md) · **Index:** [Documentation index](../README.md)
