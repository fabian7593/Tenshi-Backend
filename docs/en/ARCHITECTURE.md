# Architecture

Tenshi is a layered Express 5 + TypeORM 0.3 backend written in TypeScript, for Node.js 22.13 or newer. This page is the map: what is in the repository, how a request travels, how modules are loaded and where each big piece lives. Every part links to a guide that goes deeper.

## Contents

- [1. Overview](#1-overview)
- [2. Repository layout](#2-repository-layout)
- [3. The layers](#3-the-layers)
- [4. Module registry and boot sequence](#4-module-registry-and-boot-sequence)
- [5. Multi-tenant](#5-multi-tenant)
- [6. Events and the queue](#6-events-and-the-queue)
- [7. Cache](#7-cache)
- [8. The AI layer](#8-the-ai-layer)
- [9. Contract generation](#9-contract-generation)
- [10. Public API](#10-public-api)
- [11. Rules of the architecture](#11-rules-of-the-architecture)
- [12. Where to read next](#12-where-to-read-next)

## 1. Overview

```mermaid
flowchart TD
    Client["Client<br/>web, mobile, MCP client, Postman"] --> MW["Middlewares<br/>request id, CORS, maintenance, JSON, helmet,<br/>rate limit, JWT + API key"]
    MW --> Routes["Routes<br/>GenericRoutes of each module"]
    Routes --> Builder["RequestHandlerBuilder"]
    Builder --> Ctl["Controller"]
    Ctl --> Svc["GenericService"]
    Svc --> Repo["GenericRepository"]
    Repo --> Adp["Adapter<br/>TypeORM, the engine of DB.TYPE"]
    Adp --> DB[("Database")]
    Svc -. events after commit .-> Bus["EventBus"]
    Bus --> Aud["Audit"]
    Bus --> Q["Durable queue<br/>table jobs"]
    Q --> Wrk["Workers<br/>every process"]
    Ctl -. providers .-> Fac["Factories<br/>AI, email, files, OAuth, payments"]
```

Three ideas explain most of the design:

- **A framework and an application.** `tenshi/` is the framework; `src/` is only your application. The framework never imports from `src/`. ([ADR 0001](adr/0001-framework-and-app-split.md))
- **Everything is a module.** A feature is declared once with `defineModule` and switched on in `MODULES`. ([ADR 0008](adr/0008-modules-as-single-source-of-truth.md))
- **Generic classes plus declarations.** Routes declare what they need; generic controller, service and repository do the work. You write only what is special. ([guide](core/request-lifecycle.md))

## 2. Repository layout

```text
tenshi/                  the framework (everything Tenshi brings to any project)
  app/                   App.ts (createApp, TenshiMain, Shutdown), Composition.ts, Entities.ts
  builtin/<module>/      the modules that come with Tenshi: routes, controllers, services, DTOs
  entity/                the TypeORM entities of the framework
  migrations/            the migrations of the framework (one folder per module)
  generics/              RequestHandlerBuilder, GenericController, GenericService, GenericRepository
  modules/               defineModule, ModuleRegistry, ModuleRoutes, ModuleStateRepository
  middlewares/           StartMiddleware (JWT + API key), rate limit, CORS, maintenance, errors
  persistance/           database adapters, Transaction, TransactionScope, migration runner
  config/                ConfigManager, StartupGuard, hot reload, .env reader
  events/  queue/  jobs/ EventBus, JobQueue + JobWorker, JobScheduler (cron)
  cache/  tenancy/  rbac/  security/  audit/  privacy/
  ai/  embeddings/  matching/  mcp/  oauth/  payments/  billing/  credits/  webhooks/  uploads/
  openapi/               route registry, probe, OpenAPI builder
  cli/  seeds/           CLIs and seeds (run by npm scripts)
  aliases.ts  index.ts   the path aliases and the public entry point
src/                     only the application
  server.ts              the start: node build/src/server.js
  appModules.ts          the composition: which modules exist, in what order
  modules/  entity/  migrations/  prompts/  seeds/   your code (each folder has a README)
automation/              development tools: the generator, the installer, the contract generators
test/  docs/  client/    tests, documentation, the generated TypeScript client
```

The two folders in one table:

| Folder | What it is | Who changes it |
|---|---|---|
| `tenshi/` | The framework: the core, `tenshi/builtin/` (users, roles, billing, AI, uploads...), their entities, migrations, CLIs, seeds, templates and messages. It knows nothing about your business. | Rarely: when you improve the framework. |
| `src/` | Your modules, entities, migrations, prompts and seeds, `appModules.ts` and `server.ts`. | Every day. |

Rules that keep them apart:

- `tenshi/` never imports from `src/`, `@modules/*`, `@index/*`, `@entity/*` or `@data/*`. The only link is a path convention: `tenshi/app/Composition.ts` loads `src/appModules`. `test/unit/Architecture.test.ts` enforces it and ESLint repeats it.
- The alias `@TenshiJS/*` points to `tenshi/`; `@modules/*`, `@entity/*`, `@index/*`, `@data/*` point inside `src/`. `tsconfig.json`, `jest.config.js` and `tenshi/aliases.ts` must stay in sync (a test checks it).
- A built-in module you want to change is not edited: copy it into `src/modules` as a module of your own, or extend it from there.

## 3. The layers

| Layer | Where | Why it exists |
|---|---|---|
| **Middlewares** | `tenshi/middlewares`, mounted in `tenshi/app/App.ts` | Security for **every** request lives in one place; a new route cannot forget it. |
| **Routes** | `tenshi/builtin/<m>/routers`, `src/modules/<m>/routers` | One file shows every endpoint and its rules. |
| **RequestHandlerBuilder** | `tenshi/generics/RequestHandler` | A route *declares* what it needs; the checks run the same everywhere. |
| **Controller** | `tenshi/generics/Controller` | Turns a request into an answer. `GenericController` has get, get_all, add, edit, delete and the bulk versions. |
| **Service** | `tenshi/generics/Services/GenericService.ts` | Runs the checks before the work and turns every error into a safe answer. |
| **Repository** | `tenshi/generics/Repository/GenericRepository.ts` | The only layer that talks to the database; updates accept a *scope*; joins the transaction in course; filters by tenant. |
| **Adapters** | `tenshi/persistance`, `ai/providers`, `payments/providers`... | Hide a vendor behind an interface; changing it is configuration. |

A request walk-through with real responses is in [Layers and a request from end to end](core/request-lifecycle.md). Every answer has the same envelope:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "id": 7 },
  "info": "Insert Entry Successful"
}
```

`pagination` appears only in lists. Errors keep the shape with `data: null`; a server error answers a generic text plus an error reference, and the masked details go only to the log. Codes: **400** validation (also a missing header), **401** invalid or revoked token, **402** not enough AI credits, **403** no permission, **404** not found or module off, **409** conflict, **422** idempotency key reused with another body, **429** rate limit, **503** maintenance or shutting down.

## 4. Module registry and boot sequence

A module is declared once ([guide](core/modules-and-generator.md)). `src/appModules.ts` lists them; importing it registers them in `moduleRegistry`. The registry tells **on** (config), **installed** (tables exist), **loaded** (this process registered its entities) and **active** (loaded and on).

```mermaid
flowchart TD
    S["src/server.ts<br/>aliases, error handlers, signals"] --> M["TenshiMain()"]
    M --> C["createApp()"]
    C --> G["assertSafeProductionConfig<br/>moduleRegistry.assertConfiguration"]
    G --> T["fixTenancyModeAtStart<br/>startCache"]
    T --> D["Database.getInstance(entities of the modules on or installed)<br/>migrations of those modules"]
    D --> W["warnings, registerReactions<br/>subscribers, queue handlers, privacy"]
    W --> E["Express: middlewares, then<br/>mountModuleRoutes: health first, the rest after security"]
    E --> N["RouteNotFound, ErrorHandler"]
    N --> L["server.listen"]
    L --> J["registerJobs, startJobs<br/>startQueueWorker, hot reload"]
    J --> R["signalReady (cluster)"]
```

The order inside `createApp` (`tenshi/app/App.ts`):

1. Production guard (refuses empty or development secrets) and module rules (a module that needs one that is off stops the start with what to change).
2. Tenancy mode fixed for the life of the process; the cache driver started.
3. The database connection, with the entities of modules that are on or installed; their migrations when `DB.MIGRATIONS_RUN` is true.
4. `registerReactions()`: subscribers, queue handlers and privacy handlers of the loaded modules.
5. Middlewares in order: request id, shutdown header, CORS, **`/health` and `/ready`**, maintenance, body parsers, helmet, rate limit, `StartMiddleware` (JWT and API key), logging, HTTP cache rules.
6. The routes of the modules (each behind a gate that answers 404 while its module is off), your extra routes, not-found, error handler.

`TenshiMain` then listens, starts the cron jobs (in a cluster, only the first process), the queue worker (every process) and the config hot reload. `Shutdown` runs in reverse: `/ready` answers 503, the server stops accepting, jobs and the worker finish, events drain, the cache and the pool close.

The cluster is native by default (`scripts/native-cluster.js`) and uses pm2 only if you installed it ([ADR 0016](adr/0016-native-cluster-pm2-optional.md), [Deployment](DEPLOYMENT.md)).

## 5. Multi-tenant

`TENANCY.MODE` is `single` (default) or `multi`. The **schema is the same** in both: tenant tables always have a nullable `tenant_id`, so changing mode is a change of data, not of schema ([ADR 0003](adr/0003-same-schema-single-and-multi-tenant.md)).

- A module lists its tenant entities in `tenantEntities`. `GenericRepository` fills and filters the tenant column using the organization stored in an `AsyncLocalStorage` (`tenshi/tenancy/TenantContext.ts`).
- The filter **fails closed**: without an organization in multi mode a query is refused, and not even the super admin sees another organization unless they enter it or use `withoutTenant("reason")` ([ADR 0018](adr/0018-tenant-filter-fails-closed.md)).
- Jobs and webhooks run with `runWithTenant(<organization>)` or `withoutTenant("reason")`.
- A user has one role ([ADR 0002](adr/0002-one-role-per-user.md)); in multi mode the effective role comes from the membership in the organization of the token. Changing organization opens a new session.
- Caches and keys of tenant data carry the organization.

Guide: [Multi-tenant (organizations)](modules/multi-tenant.md).

## 6. Events and the queue

- **EventBus** (`tenshi/events`): typed, in-process. Subscribers are `sync` (the publisher waits) or `async` (background). A subscriber error never breaks the request. Inside a transaction, `publish` waits for the commit and is dropped on rollback.
- **Durable subscribers** (`eventBus.onDurable`) turn an event into a job of the **queue** (`tenshi/queue`, table `jobs`): retries with exponential backoff and jitter, a lease so a dead worker's job is taken again, a dead state an admin can retry, idempotency keys. Handlers must be idempotent.
- **Jobs** (`tenshi/jobs/JobScheduler.ts`) are cron tasks declared by modules; they skip their run while the module is off.
- **Webhooks** use the queue for delivery and an SSRF guard for destinations.

Guides: [Queue and jobs](modules/queue-and-jobs.md), [Webhooks](modules/webhooks.md), [Transactions and concurrency](core/transactions-and-concurrency.md).

## 7. Cache

`tenshi/cache` has one interface, `ICacheStore`, over a backend adapter (`MemoryCacheBackend`, `RedisCacheBackend` when `CACHE.DRIVER` is `redis`; `ioredis` is an optional dependency). `CacheStore` adds **single-flight** (one loader per key at a time), tags, TTL, statistics and organization-aware keys ([ADR 0010](adr/0010-cache-store-abstraction.md)).

Permissions and plans are cached per process and invalidated across processes with **version stamps** in the database ([ADR 0015](adr/0015-cross-process-invalidation-stamps.md)). The revocation cache of tokens and sessions is deliberately separate: a security decision with synchronous reads. HTTP caching (ETag, Cache-Control) is opt-in per route. Guide: [Cache](modules/cache.md).

## 8. The AI layer

```mermaid
flowchart LR
    App["Your code or a route"] --> AC["AIClient"]
    AC --> GI["Input guardrails"]
    GI --> CR["Credit reservation<br/>402 when empty"]
    CR --> F["AIProviderFactory<br/>profile"]
    F --> P["IAIProvider<br/>OpenAI-compatible, Ollama, Anthropic, Gemini, Fake"]
    P --> GO["Output guardrails"]
    GO --> U["Usage + ledger settle"]
```

- `tenshi/ai`: `AIClient` (chat, structured output, streaming, cache opt-in), providers behind `IAIProvider`, guardrails (OWASP LLM Top 10), the **prompt registry** with versions and A/B ([ADR 0013](adr/0013-prompt-registry-and-ab-testing.md)), tools and the tool loop, **agents** with resumable runs ([ADR 0011](adr/0011-resumable-agent-runs.md)), RAG (`tenshi/ai/rag`) and usage.
- `tenshi/credits`: an append-only ledger, reservations and lots; no credits means 402 ([ADR 0006](adr/0006-append-only-credit-ledger.md), [ADR 0007](adr/0007-402-insufficient-credits.md)).
- `tenshi/embeddings`: a local ONNX model or the AI provider; vectors stored as BLOBs and searched exactly ([ADR 0012](adr/0012-exact-vector-search.md)).
- `tenshi/mcp`: an MCP server whose tools are *declared routes* ([ADR 0014](adr/0014-mcp-tools-are-declared-routes.md)) and an MCP client with a frozen allow-list.

Guides: [AI and agents](modules/ai-and-agents.md), [Embeddings, RAG and semantic matching](modules/embeddings-and-rag.md), [Guardrails](modules/guardrails.md), [MCP](modules/mcp.md), [Prompts and evals](modules/prompts-and-evals.md), [AI credits](modules/credits.md).

## 9. Contract generation

The API description is **generated from the code**, never written by hand ([ADR 0017](adr/0017-contract-generated-from-code.md)).

```mermaid
flowchart LR
    R["Routes of every module<br/>(all modules on)"] --> P["RouteProbe<br/>runs each route up to build()"]
    P --> C["RouteCollector<br/>permission, body, response"]
    E["Entities<br/>TypeORM decorators"] --> B
    C --> B["OpenApiBuilder"]
    B --> O["openapi.json"]
    O --> PM["Postman collection<br/>+ environment"]
    O --> TS["client/tenshi-client.ts"]
```

`npm run contract` writes `openapi.json`, the Postman collection and the TypeScript client; `npm run contract -- --check` fails if any is stale (a test does the same). In development `/openapi.json` and `/docs` are open; in production `/openapi.json` serves the generated file and is off or protected by configuration. Rule for routes: **build the `RequestHandlerBuilder` first**, and mark protocol routes with `noProbe()`. Guide: [OpenAPI, Postman and the TypeScript client](modules/openapi-and-generator.md).

## 10. Public API

What an application may import is what `tenshi/index.ts` and each folder's `index.ts` export, plus the files imported by alias (`@TenshiJS/consts/Const`, `@TenshiJS/utils/*`, `@TenshiJS/generics/*`, `@TenshiJS/entity/*`, `@TenshiJS/errors/*`, `@TenshiJS/modules/defineModule`). Anything else is internal and can change.

| Entry point | What it gives you |
|---|---|
| `tenshi/index.ts` | `createApp`, `TenshiMain`, `Shutdown`, `config`, `TenshiAppOptions`, `express`, `Router`, `JWTObject`, `HttpAction`, log helpers |
| `tenshi/modules` | The kit for a module: `RequestHandlerBuilder`, `GenericController`, `GenericRepository`, `GenericRoutes`, `getUrlParam`, types |
| `tenshi/generics` | Types of the layers: `RequestHandler`, `IRequestHandlerBuilder`, `IAdapterFromBody`, `Repository`, `EntityManager`, `Database` |
| `tenshi/events` | `eventBus`, `EventBus`, event payload types, `eventContextOf`, `systemContext` |
| `tenshi/queue` | `jobQueue`, `JobWorker`, `JobHandler`, `PermanentJobError`, `backoffDelayMs` |
| `tenshi/audit` | `recordAudit`, `registerAuditSubscribers`, `purgeOldAuditLogs` |
| `tenshi/ai` | `AIClient`, `getAIClient`, providers, `prompts`, guardrails (`registerGuardrail`), agents (`runAgent`, `Orchestrator`, `registerAgentRun`), RAG (`ragService`), credit meter, usage recorders |
| `tenshi/mcp` | MCP errors and constants, tool catalog, external tool helpers |
| `tenshi/oauth` | `OAuthProviderFactory`, providers, PKCE, `verifyIdToken` |
| `tenshi/payments` | `paymentServices`, `registerPayments`, jobs, reconciliation |
| `tenshi/webhooks` | `signWebhook`, `verifyWebhookSignature`, `WebhookService` |
| `tenshi/builtin/<module>` | The controllers, DTOs and entities of that built-in module, for example `UdcController`, `UdcDTO`, `JWTService`, `UserRepository` |

Import with the aliases (`@TenshiJS/...` in `src/`), never with relative paths that leave the repository.

## 11. Rules of the architecture

- Keep the layers: **routes → controller → builder → service → repository → adapter**. A route never queries the database; a controller never builds SQL.
- `tenshi/` never imports from `src/`.
- Every new table comes with an idempotent migration in its module's folder. `Migrations.test` fails when entities and migrations differ.
- Every new configuration key has a development value in `tenshi-config.json`, a safe default in `normalizeConfig`, and, if it is a secret, a rule in `StartupGuard.ts`.
- Several writes that go together run in one transaction (`withTransaction` or `.transactional()`). Publish events after the commit. Work that must not be lost goes to the durable queue and its handler must be safe to run twice.
- A new module comes from the generator, then you adapt it. After changing routes, run `npm run contract`.
- Provider code (AI, payments, email, files, OAuth) sits behind an interface and a factory; tests use the fake implementation, never a real service.

## 12. Where to read next

| You want to... | Read |
|---|---|
| Install and run | [Getting started](GETTING-STARTED.md) |
| Follow a request | [Layers and a request from end to end](core/request-lifecycle.md) |
| Add a feature | [Modules and the generator](core/modules-and-generator.md) |
| Know the patterns and why | [Patterns](PATTERNS.md), [SOLID](SOLID.md), the [ADRs](adr/README.md) |
| Code style | [Conventions](CONVENTIONS.md) |
| Configure | [Configuration](CONFIGURATION.md) |
| Deploy | [Deployment](DEPLOYMENT.md) |
| Test | [Testing](TESTING.md) |
| Upgrade from 1.x | [Upgrading](UPGRADING.md) |
| Study in order | [Learning path](LEARNING-PATH.md), [Glossary](GLOSSARY.md), [Working with Claude](WORKING-WITH-CLAUDE.md) |

The module guides, in learning order: [Authentication and OAuth](modules/auth.md), [Two-factor authentication](modules/two-factor.md), [Roles and permissions](modules/roles-and-permissions.md), [Transactions and concurrency](core/transactions-and-concurrency.md), [Multi-tenant](modules/multi-tenant.md), [Billing](modules/billing.md), [Payments](modules/payments.md), [AI credits](modules/credits.md), [Cache](modules/cache.md), [Queue and jobs](modules/queue-and-jobs.md), [AI and agents](modules/ai-and-agents.md), [Embeddings and RAG](modules/embeddings-and-rag.md), [Guardrails](modules/guardrails.md), [MCP](modules/mcp.md), [Prompts and evals](modules/prompts-and-evals.md), [Webhooks](modules/webhooks.md), [Uploads](modules/uploads.md), [OpenAPI and the generator](modules/openapi-and-generator.md), [Audit and logs](modules/audit-and-logs.md), [Privacy](modules/privacy.md), [Notifications and email](modules/notifications-and-email.md), [Platform](modules/platform.md).
