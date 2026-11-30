# Upgrading to Tenshi 2.0

> Language: **English** · Index: [Documentation index](README.md)

This guide is for a project that runs Tenshi **1.x** (or an early 2.0 development build) and moves to **2.0.0**.
Each line says: what it was, what replaces it, and what you do.

## Contents
- [0. Recommended order](#0-recommended-order)
- [1. Repository structure](#1-repository-structure)
- [2. Configuration](#2-configuration)
- [3. Modules, migrations and data](#3-modules-migrations-and-data)
- [4. Roles and permissions](#4-roles-and-permissions)
- [5. Payments, plans and credits](#5-payments-plans-and-credits)
- [6. AI, agents, RAG, prompts, MCP and embeddings](#6-ai-agents-rag-prompts-mcp-and-embeddings)
- [7. Files, uploads and cache](#7-files-uploads-and-cache)
- [8. Security, sessions and audit](#8-security-sessions-and-audit)
- [9. API contract](#9-api-contract-openapi-postman-client)
- [10. Generator, installer and skills](#10-generator-installer-and-skills)
- [11. Deployment: pm2 and Docker](#11-deployment-pm2-and-docker)
- [12. Breaking changes in the TypeScript API](#12-breaking-changes-in-the-typescript-api)
- [13. Express 5, Node.js 22 and the tools](#13-express-5-nodejs-22-and-the-tools)
- [14. Providers up to date with their documentation, and the load test](#14-providers-up-to-date-with-their-documentation-and-the-load-test)
- [15. One configuration per environment, the small configuration, the map and the community files](#15-one-configuration-per-environment-the-small-configuration-the-map-and-the-community-files)

## 0. Recommended order
1. Update the code and run `npm install` (pm2 is no longer a dependency: see section 11).
2. Run `npm run migration:run` (or set `DB.MIGRATIONS_RUN`). Old migrations were never touched; new ones are idempotent and per module.
3. Move from `roles.json` to the database (section 4) and from `*.ENABLED` flags to `MODULES.*` (section 2).
4. Read the list of code changes (section 12) against your own code.
5. Run `npm run contract` if your app adds routes of its own (section 9).

## 1. Repository structure
- **The built-in modules moved from `src/modules` to `tenshi/builtin`** (ai, audit, auth, billing, cache, config, credits, document, email, embeddings, health, jobs, log, mcp, notification, openapi, organization, payments, preferences, privacy, prompts, rag, role, semantic, udc, uploads, user, webhooks). Import them as `@TenshiJS/builtin/<module>/...`.
  - If you modified a built-in module in 1.x, move your changes into a module of your own in `src/modules`, or extend it from there.
- Framework entities (Document, Notification, Organization*, SemanticNote, UnitDynamicCentral, UserNotification) moved from `@entity/X` to `@TenshiJS/entity/X`. Their migrations moved from `src/migrations` to `tenshi/migrations` (same class names: installed databases notice nothing).
- Aliases: `@index/index` becomes `@TenshiJS/index`; `@index/app` becomes `@TenshiJS/app/App`; `@index/entities` becomes `@TenshiJS/app/Entities`; `@modules/index` becomes `@TenshiJS/modules/index`; `@index/consts/Const` becomes `@TenshiJS/consts/Const`; `@utils/FileUtils` becomes `@TenshiJS/utils/FileUtils`. The aliases `@templates` and `@utils` were removed.
- `package.json`: `main` is `build/tenshi/index.js`; the `:prod` scripts of the CLIs use `build/tenshi/cli/*.js`. `src/aliases.ts` moved to `tenshi/aliases.ts` (`import '../tenshi/aliases'` in `src/server.ts`).
- `src/cli`, `src/seeds`, `src/consts`, `src/utils` and `src/templates` no longer exist. The `npm run` commands are the same.
- Config: `URL_FILES.TEMPLATES_PATH` is `../templates`, `EMAIL_LANGUAGES_PATH` is `../data/json/emailMessages`, `REGEX_JSON` is `/tenshi/data/json/regex.json` (relative to `tenshi/utils`). If you customized them, keep them pointing at your own folders.
- `src/data/json/messages.json` holds only the messages of the app. They are added to the framework messages and now **override** them.
- `ai.*` prompts moved from `src/prompts` to `tenshi/ai/prompts/seeds`; `src/prompts` is for the prompts of your app.
- `src/appModules.ts` has two anchor comments (`// tenshi:generated-imports`, `// tenshi:generated-modules`): the generator adds modules there. Without them it asks you to add the module by hand.

## 2. Configuration
- **`*.ENABLED` flags of modules** (`AI`, `OAUTH`, `PAYMENTS`, `WEBHOOKS`, `QUEUE`, `VECTOR`) become `MODULES.ai`, `.oauth`, and so on. Startup warns about each one still in the file; they are no longer read. Only affects development builds of 2.0.
- `SERVER.MAX_REQUEST_PER_SECOND` becomes `SERVER.RATE_LIMIT { ENABLED, MAX_REQUESTS, WINDOW_SECONDS }` (default without the key: 10 per second).
- `SUPER_ADMIN.ROLE_CODE` becomes `SERVER.SUPER_ADMIN_ROLE`. `SERVER.CUSTOMER_REGULAR_ROLE` becomes `ROLES.CLIENT_ROLE`. Delete `TEST.ROLE_TEST`.
- `EMAIL.SERVICE` becomes `EMAIL.HOST`, `PORT`, `SECURE` (without `HOST` mail goes to the `log` transport).
- Removed keys that startup warns about: `AI.RAG.HYBRID` (RAG is hybrid when the `embeddings` module is on; new `AI.RAG.RRF_K`), `AI.CHAT.SYSTEM_PROMPT` (now the `ai.chat` prompt), `PLANS.CATALOG` and `PLANS.DEFAULT_PLAN` (now in the database).
- New keys, all with defaults: `TENANCY`, `CREDITS`, `CACHE.*`, `UDC.CACHE_SECONDS`, `UPLOADS.*`, `OPENAPI`, `EMBEDDINGS`, `MATCHER.PROFILES`, `AI.CREDITS.PAUSE_AT_PERCENT`, `AI.AGENTS.*`, `AI.LIMITS.*`, `AI.RAG.REQUIRE_CITATIONS`, `AI.PROMPTS`, `AI.EVALS`, `AI.GUARDRAILS`, `MCP`, `PLANS.*`, and the `MODULES` entries `credits`, `cache`, `uploads`, `openapi`, `embeddings`, `rag`, `prompts`, `mcp`, `organizations`. See [CONFIGURATION](CONFIGURATION.md).
- New environment variables: `TENSHI_REDIS_URL`, `TENSHI_UPLOADS_SIGNING_SECRET`, `TENSHI_MCP_ENCRYPTION_KEY`, `TENSHI_INSTANCES`, `TENSHI_CLUSTER_MODE`, `TENSHI_CLUSTER_PID_FILE`. `ConfigManager` reads a `.env` next to the config file (it never overrides the real environment, and is not read when `NODE_ENV=test`).
- `AUDIT.ENABLED=false` no longer turns off security events or the declared audited actions.
- Multi-tenant mode: `TENANCY.MODE = "multi"` after `npm run tenancy:to-multi` (section 3).

## 3. Modules, migrations and data
- **Installed is not the same as enabled.** An installed but disabled module stays loaded (entities, migrations and routes behind a gate). "Installed" is decided by the registered migrations, not by the row in `tenshi_modules`.
- Migrations are per module (`tenshi/migrations/<module>`, `src/migrations/<module>`) and load only if the module is on or installed.
- `npm run module:purge <module>` drops the tables of a disabled module (with an `.sql` backup and a typed confirmation). It refuses if the module is core, is on, another module depends on it, or an external foreign key points at it.
- New modules: `organizations` (on; routes answer 404 in single mode), `credits` (off), `cache`, `uploads` (on), `openapi` (on), `embeddings` (off), `rag`, `prompts`, `mcp` (off). All new migrations are idempotent.
- `BillingOwners` **renames** `subscriptions.current_for_user` to `current_owner` and `usage_counters.user_id` to `owner_id`. Raw SQL of your own that reads those columns must use the new names.
- Multi-tenant: `npm run tenancy:to-multi` fills `tenant_id` in the tenant tables (including `ai_runs` and `ai_conversations`). Old conversations of an app that was already multi have `tenant_id` NULL: assign them an organization with an `UPDATE` if you want to see them.
- New `defineModule` options: `tenantEntities`, `activeWhen`, `seed(dataSource, config)`, `mcpTools`, `mcpPrompts`; `grantTo` accepts `"owner"`.
- `GET /privacy/export` has new sections `organizations` and `credits`; deleting an account anonymizes the wallet.
- The table `ai_chunks` (old RAG) stays with its data and nobody reads it. Ingest again with `POST /rag/documents` and drop it by hand if you want.

## 4. Roles and permissions
- **`roles.json` is no longer read** (neither `URL_FILES.ROLES_JSON` nor `ROLES.SOURCE`). To upgrade: run `npm run migration:run`; before the first start set `ROLES.CLIENT_ROLE` to the code of your public role of 1.x (otherwise a new role `client` is created); then run **once** `npm run roles:import -- ./path/to/roles.json` (it asks you to type `import roles`, only adds, and can be repeated). Finally delete the file and the key. What you used to add to the file is now declared in `defineModule({ permissions: [...] })`; roles are edited through `/roles`.
- The first start seeds the system roles with their permissions. The super admin no longer needs modules listed in a file.
- **Giving a role requires holding all its permissions** (with the same or a wider scope) in `PUT /users/:id/role`, `/user/edit` and `/user/add`, for every actor but the super admin (before, the level was enough). `admin` includes `client` and `owner` includes `client`: each start adds to them the `client` permissions they lack, and you cannot remove a `client` permission from them (403 `ROLES_KEEP_CLIENT_PERMISSIONS`).
- `roles.is_org_assignable` (set on `client` and `owner`): `POST/PUT /roles` accept it only from the super admin.
- `/user/edit` on your own account no longer changes role or status (not even for the super admin). An admin (level 80) can edit users of a lower level. Registering without `role_code` gets the `is_default` role (before: 400), and a role in the body is no longer forced.
- New seeded permissions: `organization.*`, `organization.billing`, `ui.organizations`, `plan.*`, `plan_price.*`, `coupon.*`, `credit_pack.*`, `ai_credit_rate.*`, `credits.read`, `credits.adjust`, `cache.read`, `cache.clear`, `upload.*`, `openapi.read`, `ai.update`, `rag.*`, `embeddings.read`, `embeddings.reindex`, `ai_prompt.*`, `prompts.publish`, `mcp.connect`, `mcp.use_tools`, `mcp.manage`. The sample screens and the sample "Analyst" role are no longer seeded.
- The message `UNKNOWN_ROLE` changed; `screens_access` in the login answer is `[]` instead of null.
- In multi mode `res.locals.jwtData.role` is the effective role in the organization and `platform_role` the platform one; `GET /me/permissions` shows the role of the active organization.

## 5. Payments, plans and credits
- **`Idempotency-Key` is mandatory** when you create payments and refunds (400 without it); a random one is no longer generated. See [Payments](modules/payments.md).
- Payments and refunds have the state `unknown` ("to reconcile"): a provider timeout answers 200 with `status: "unknown"` (before: 502). New route `POST /payments/:id/refunds/:refundId/resolve`.
- `IPaymentProvider` has two new required methods: `findPayment(lookup)` and `findRefund(lookup)`. `PaymentError("provider_unavailable")` is new (502).
- **Plans moved to the database.** `PLANS.CATALOG` and `PLANS.DEFAULT_PLAN` are imported once at the first start (or `migration:run` / `setup`) and then ignored. Manage plans with `/plan`, `/plan_price` and `/coupon`. With no catalog and an empty table, Free and Pro are seeded. A free trial is once per account (or organization).
- Code: `tenshi/billing/Plans.ts` is async (`await getPlan(code)` returns a `CatalogPlan`); `planProblems`, `problemsOfPlan` and `PlanConfig` were removed. `addInterval(date, interval, count, timeZone)`. New `FeatureFlags.setPlanFeaturesSource`.
- New routes: `POST /me/subscription/change`, `POST /me/coupons/redeem`, `GET /me/coupons`. `POST /me/subscription` accepts `price_id` and `coupon_code`. `GET /plans` adds `prices`, `credits` and `id`. In multi mode `organization.billing` is needed to pay, change, cancel and redeem.
- **Credits** (`MODULES.credits = true`, then `migration:run`): with the module on, every AI call with a user or organization needs credits (no balance: 402, `AIError` `insufficient_credits`). Give credits with a plan that has `credits.ai`, a package, or an adjustment. New payment purpose `credit_pack` (`registerPaymentPurpose`). `IAIUsageRecorder.record` may return the id; `RequestHandlerBuilder.requireCredits(n)`. See [Credits](modules/credits.md).
- `PermissionService.invalidate()` and `PlanCatalog.invalidate()` return `Promise<void>`.

## 6. AI, agents, RAG, prompts, MCP and embeddings
- **`POST /ai/agents/run` was removed.** Use `POST /ai/runs { agent: "draft-verify-refine", input: {...} }`. It answers the queued run; follow it with `GET /ai/runs/:id/events` or `GET /ai/runs/:id` (its answer changed). A run not approved by its review now pauses with reason "limit" (before it ended "rejected"; use `onLimit: "stop"` for the old behavior). New permission `ai.update`.
- **`tenshi/ai/agents/RunTrace.ts` was deleted** (`IRunTraceRecorder` and friends): use `IRunStore` / `MemoryRunStore`. `Orchestrator` no longer has `finish()`, `fail()` or `trace()` (use `steps()` and `totals()`); `OrchestratorOptions.recorder` is now `store`; register the runs of your app with `registerAgentRun(...)`. A tool with `AITool.permission` in a run agent now runs if the user holds the permission (`OrchestratorOptions.can`).
- **`POST /ai/rag/ingest` and `/ai/rag/ask` were removed.** Use the `rag` module (`MODULES.rag = true`; it needs `queue`, and `/rag/ask` needs `MODULES.ai`): `POST /rag/documents`, `POST /rag/ask`, `POST /rag/search`. The permission changes from `ai.create` to `rag.*`. Removed: `VectorRagStore`, `MemoryRagStore`, `IRagStore`, `RagChunkInput`, `keywordScore`, `AiChunk` and `indexExtractedText()` (use `POST /rag/documents { extraction_id }`). `RagService` changed completely (`ragService()`).
- The `vector` module no longer depends on `ai` and has no entities; `MODULES.vector` is still the switch for MariaDB 11.7+ vector support.
- Prompts: `AI.CHAT.SYSTEM_PROMPT` becomes the prompt `ai.chat` (`src/prompts/ai.chat.md` or `POST /prompts/ai.chat/versions`); `GROUNDED_SYSTEM_PROMPT` / `buildGroundedPrompt()` become the prompt `rag.answer` and `groundedQuestion()`; `TASK_SCHEMA` / `TASK_EXTRACTOR_ROLE` become the prompt `ai.task_extractor`. `AgentDefinition.role` is optional (or `prompt: { key, values }`). Module `prompts` (`MODULES.prompts`; an existing install turns it on and runs `migration:run`).
- **The model now receives tool results fenced** (`<untrusted_data source="tool:...">`, with `& < >` escaped). Review a prompt of yours that relies on the raw format. A RAG answer without a citation becomes "I could not confirm that in the documents." (`AI.RAG.REQUIRE_CITATIONS: false` restores the old behavior). Guardrails: `AIErrorCode` `guardrail` (422). See [Guardrails](modules/guardrails.md).
- MCP: module `mcp` (`MODULES.mcp = true`, then `migration:run`); set `TENSHI_MCP_ENCRYPTION_KEY` for servers with credentials; the public route `/mcp` is added by itself to `REQUEST_WITHOUT_JWT/_API_KEY`; `npm run mcp:stdio`. See [MCP](modules/mcp.md).
- Local embeddings: `npm run embeddings:download` (optional dependencies `onnxruntime-node`, `@huggingface/tokenizers`; the folder `models/` is in `.gitignore`). **The recommended model is downloaded from a pinned Hugging Face commit and the SHA-256 of every file is checked** (a file that does not match is deleted and the command fails). A model of your own is downloaded unchecked, and the command says so.
- **If, after a hard stop of MariaDB, the keyword search of RAG finds nothing**, run `npm run tenshi rag rebuild-fulltext`. It rebuilds the FULLTEXT index of `rag_chunks` without losing rows.

## 7. Files, uploads and cache
- `IFileStorage` has two new methods, `stat(key)` and `read(key, range?)`; a storage of your own must implement them. `LocalDiskStorage` retries the rename when Windows holds the file for a moment.
- `MODULES.uploads` (on; depends on `document` and `queue`); `UPLOADS.*`; per-plan limit `uploads.max_file_mb`. New tables `uploads`, `data_imports`, `text_extractions`. New public route `/document/signed/:token`. CORS allows `Range` and the tus headers, and exposes `Content-Range`, `Upload-Offset` and others. With S3, parts must be at least 5 MB. Optional dependencies `@tus/*`, `unpdf`, `mammoth`.
- Cache: module `cache` (permissions `cache.read` / `cache.clear`), `CACHE.*`, optional dependency `ioredis` (`TENSHI_REDIS_URL`). **The implicit ETag of Express is off**: use `CACHE.HTTP.RULES` or `httpCache()`. `StampName` accepts `cache:*`; `UdcController` uses `UdcRepository`.

## 8. Security, sessions and audit
- Migrations `RolesAndPermissions` and `UserSessions` (roles, permissions, `tenshi_cache_versions`, `user_sessions`, `audit_logs.is_security`, index `users.role_code`). With `JWT.REVOCATION_STORE = "database"` every authenticated request reads the version stamp (one primary-key query).
- `entity.*` is no longer a declared action of the audit module (it still follows `AUDIT.ENABLED`).
- `StartMiddleware` and `RateLimitMiddleware` accept in-process requests; `SsrfGuard.refusedAddresses/guardedLookup` accept `SsrfSettings`.

## 9. API contract (OpenAPI, Postman, client)
- **`Tenshi.postman_collection.json` is now a generated file** (do not edit it). Special requests and scripts go in `automation/postman-scenarios.json`, then run `npm run postman`. Request names are `METHOD /path`.
- `generatePostmanCollection` was removed from `automation/AutomationTest.ts` and its output `test/generated/postman/` (`test/generated/` was removed from `.gitignore` and `tsconfig.json`).
- Versioned generated files: `openapi.json`, `Tenshi.postman_environment.json`, `client/tenshi-client.ts`. Regenerate with `npm run contract` whenever you add or change a route (a test fails if they are stale). `npm run contract -- --check` verifies.
- `MODULES.openapi` and `OPENAPI` (with `FILE`): in production the deployment must include `openapi.json` (the Dockerfile does). The routes `/openapi.json`, `/docs` and `/docs/*` are public, and in production answer 404 unless `OPENAPI.PRODUCTION = "protected"`. Dependencies: `swagger-ui-dist` (optional), `@seriousme/openapi-schema-validator` (dev).
- In each route, build the `RequestHandlerBuilder` **before** doing any work. Protocol routes that do not use it are marked with `noProbe()` (`/health`, `/ready` and `/document/signed/:token` already are). `GenericRoutes.describe()` documents what the builder does not declare. While the contract is generated, webhook delivery is blocked like the database and the provider network. See [OpenAPI](modules/openapi-and-generator.md).

## 10. Generator, installer and skills
- `automation/Tenshi.ts` no longer exports `parseCommand`, `generateModule` or `USAGE`: they moved to `automation/GenerateCommand.ts`.
- Controllers made by `generate module` extend `ActionController` and have `answerError`; the generated service exports `<Name>RuleError` and the controller its status table (`answerRules`). Code already generated keeps working.
- `npm run tenshi` is the single entry point (`init`, `generate` with `--dry-run` / `--no-tests` / `--spec`, `module`, `migrate`, `contract`, `roles:import`, `tenancy`, `embeddings:download`, `rag rebuild-fulltext`). New files: `.claude/skills/*`, `AGENTS.md`, `automation/specs/*`, `src/modules/<module>/module.spec.json`. New `.gitignore` lines: `tenshi-config.json.bak-*`, `.tenshi-cluster.pid`.
- Quality: `npm run lint` (ESLint: unused variables and imports, `prefer-const`, `no-var`, imports only by alias, `tenshi/` never imports from `src/`) runs in CI. New dev dependencies: `eslint` and `typescript-eslint`. See [CONVENTIONS](CONVENTIONS.md).

## 11. Deployment: pm2 and Docker
- **pm2 is no longer a dependency** (it is AGPL-3.0). Install it globally (`npm i -g pm2`) or use the native Node cluster. `npm run start:cluster` uses pm2 if it is on the PATH, and the native cluster otherwise (N processes from `TENSHI_INSTANCES`, `NODE_APP_INSTANCE` 0..N-1, restart of a crashed worker, graceful stop, one-by-one reload with SIGUSR2 on Linux/macOS). `TENSHI_CLUSTER_MODE=native` forces the native one. The native mode runs in the foreground (it is not a daemon). Without pm2, `npm run cluster:status`, `stop` and `reload` say so clearly. See [DEPLOYMENT](DEPLOYMENT.md).
- **Dockerfile:** `ARG WITH_PM2=true` installs pm2 globally; `--build-arg WITH_PM2=false` builds the image without it. The image command is now `node scripts/cluster.js runtime` (pm2-runtime if present, native cluster if not): **the default changes to 2 processes** (`TENSHI_INSTANCES=1` for one). It copies `scripts/` and `ecosystem.config.js`.
- A deployment with PM2 or by hand must copy `openapi.json` next to the app.

## 12. Breaking changes in the TypeScript API
- Rule errors: **one helper** (`tenshi/errors/answerRuleError.ts`) and one base class (`RuleError`). Removed: `answerAIError`, `answerCreditError`, `answerMcpError`, `answerOrganizationError`, `answerBillingError`, `answerRoleRuleError` and `answerBillingRuleError`. Each module now exports its table `<MODULE>_RULES`, and the controller calls `this.answerRules(reqHandler, error, TABLE)` (`ActionController`) or `answerRuleErrorOrGeneral(...)`. The rule error classes (`RoleRuleError`, `CreditError`, `PaymentError`, `AIError`, `McpError`...) keep the same `code` and now extend `RuleError`. HTTP statuses and texts did not change. A controller of your own that imported an `answer<X>Error` must move to the table.
- New reserved name in action controllers: `answerRules`.
- Dead code removed: `ConstEnums` (the `DOC_TYPE_*` constants of `Const.ts`), `formatNormalDate` and `format12Hour` (`tenshi/utils/formatDateUtils.ts`), `generateRandomCode` (`tenshi/utils/generalUtils.ts`), `AUDIT_MODULE` (`AuditRoutes`). Unused keys of `messages.json`: `DONT_DELETE`, `ERROR_BODY_JSON`, `VALID_TOKEN_SUCCESS`, `INVALID_REFRESH_TOKEN`, `PREFERENCE_INVALID`, `PAYMENT_PROVIDER_DISABLED`, `PAYMENT_FLOW_NOT_SUPPORTED`, `PAYMENT_INVALID_REQUEST`, `PAYMENT_INVALID_TRANSITION`, `PAYMENT_REFUND_NOT_SUPPORTED`, `PAYMENT_INVALID_AMOUNT`, `PAYMENT_PROOF_INVALID`, `PAYMENT_NOT_MANUAL`, `AI_NOT_FOUND`. A project that uses one of them defines it in its own `src/data/json/messages.json`.
- `GeneralTransporter` becomes `SmtpTransporter`; `RoleRepository` is gone (use `getPermissionService()`).
- The event bus events, `AIToolContext`, `AgentOutput`, `ToolLoopResult`, `IAICreditMeter`, `HttpAction.dynamicErrorMessageDirectly(status, message, data?)`, `AIClientOptions.maxOutputTokens`, `useCreditMeter` and the types of `tenshi/ai` grew optional fields; none removes a field.
- `LogController.getAllLogs` moved to `LogRepository.findByFilters`; the `UPDATE` of `sessions_valid_after` moved from `UserController` to `UserRepository.markSessionsValidAfter`.
- The rules of the auth, oauth, document, email and user controllers moved to services: `AuthService`, `OAuthLoginService.login` / `unlink`, `DocumentService`, `UserEmailService` and `UserService`, with the tables `AUTH_RULES`, `OAUTH_PROVIDER_RULES`, `OAUTH_ACCOUNT_RULES`, `DOCUMENT_RULES`, `EMAIL_RULES` and `USER_RULES`. `OAuthError` now extends `RuleError`. `OAuthLoginService.unlink(user, provider, context)` became `unlink(userId, provider, context)` and throws `OAuthAccountError` instead of answering `"not_linked"` / `"last_login_method"` (the type `UnlinkResult` was removed). Routes, statuses and texts did not change.

## 13. Express 5, Node.js 22 and the tools
- **Node.js 22.13 or newer** (`engines` in `package.json`); CI runs on Node 22, 24 and 26.
- **Express 5** (`express` ^5.3, `body-parser` ^2, `@types/express` ^5). The routes and answers of Tenshi did not change. In the routes of your own app:
  - a wildcard needs a name: `*` becomes `/*path` or `{/*path}`; `:id?` becomes `{/:id}`; a path has no regular expressions nor `( ) [ ] + ?` (see [CONVENTIONS](CONVENTIONS.md#3-routes));
  - `req.query` is a getter: do not assign it. The query parser is the simple one (`?a[b]=1` is the key `a[b]`, not an object); an app that needs nested objects sets `app.set("query parser", "extended")`;
  - the values of `req.params` are typed `string | string[]` (a named wildcard gives an array): read them with `String(req.params.id)`;
  - `res.send(status)`, `res.json(body, status)`, `res.redirect(url, status)`, `app.del`, `req.param()` and `res.sendfile` are gone: use `res.status(code).send()`, `res.redirect(status, url)`, `app.delete`, `req.params` / `req.query` and `res.sendFile`;
  - a rejected promise of an `async` handler now reaches the error handler (before, it was an unhandled rejection);
  - without a body `req.body` stays `undefined` in Express 5; the app of Tenshi sets it to `{}` after `express.json`, as in 1.x. An app that builds its own Express app does the same;
  - code that walked `app._router.stack` uses `app.router.stack`: `layer.regexp` is gone (use `layer.match(path)`) and `route._handles_method` is `route._handlesMethod`. `InProcessRequest` no longer sets `request._body` (body-parser 2 does not read it).
- **TypeScript 6** (`tsconfig.json`): `"types": ["node", "jest"]` (TypeScript 6 includes no `@types` package by default), no `baseUrl` (the `paths` start with `./`), and `"moduleResolution": "node10"` with `"ignoreDeprecations": "6.0"` until TypeScript 7. A project with its own `tsconfig.json` does the same.
- **Jest 30** (`@types/jest` 30): the alias matchers it removed (`toBeCalled`, `toBeCalledWith`, `toReturn`, `toThrowError`...) become `toHaveBeenCalled`, `toHaveBeenCalledWith`, `toHaveReturned` and `toThrow`.

## 14. Providers up to date with their documentation, and the load test

- **Stripe:** every call sends `Stripe-Version` (default `2026-11-18.endive`, key `PAYMENTS.PROVIDERS.STRIPE.API_VERSION`). **What to do:** set the same version on your webhook endpoint in the Stripe dashboard. The direct flow sends `allowed_payment_method_types[0]=card` instead of `payment_method_types[0]=card` (Stripe removed the old field from `2026-09-30.endive`); an older pinned version keeps the old field.
- **PayPal:** the webhook check posts `webhook_event` byte for byte, as PayPal requires. Nothing to do.
- **Anthropic:** the temperature is no longer sent to Claude 4.7 and later nor to the 5.x models (they answer `400`). `usage.inputTokens` now includes the cache reads and writes (before, only `input_tokens`), and `cachedInputTokens` reports the reads. The adapter now streams. **What to do:** nothing; the credits of a cached call are now computed on the whole input.
- **OpenAI:** `api.openai.com` receives `max_completion_tokens` instead of `max_tokens`; the other compatible servers keep `max_tokens`.
- **Gemini:** the output tokens include the thinking tokens, the summaries of the thinking stay out of the answer, the cached prompt is reported, and the adapter streams.
- **S3:** with `FILE_STORAGE.AWS.ENDPOINT` the client sets `requestChecksumCalculation` and `responseChecksumValidation` to `WHEN_REQUIRED` (S3-compatible services do not accept the default checksums of the SDK).
- **`npm run load`** (new, with the dev dependency `autocannon`) measures `/health`, the login and a listing. It is not part of the suite.
- **CI:** `.github/workflows/ci.yml` has a database user with a generated password, the contract check and a `docker` job (image, `/health`, `/ready`, newman). Nothing to do in your project.
- **Test helpers:** a test that revokes tokens (logout, password reset) removes them with `DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?` (the table has no `created_date`).

## 15. One configuration per environment, the small configuration, the map and the community files

- **`tenshi-config.prod.json` is no longer ignored by git.** The files of the environments (`tenshi-config.<environment>.json`) are committed and hold **no secrets**; only `tenshi-config.local.json` is ignored. **What to do:** if your `tenshi-config.prod.json` has real secrets (a 1.x habit), move them to `.env` or to `TENSHI_*` variables (recommended) or add `tenshi-config.prod.json` to your `.gitignore` **before** you commit or build an image with it (both ways work; see [Where the secrets go](CONFIGURATION.md#where-the-secrets-go)), and run `npm run tenshi config check -- --env=prod`: it warns about every secret written in a committed file, by name, never by value. `.dockerignore` keeps every `tenshi-config.*.json` out of the image: mount the file at run time, as before.
- **`TENSHI_ENV`** (new) picks `tenshi-config.<environment>.json`. Without it nothing changes. The order is now: explicit path, `TENSHI_CONFIG`, `TENSHI_ENV`, `NODE_ENV=production` (`tenshi-config.prod.json`), `tenshi-config.json`.
- **`npm run tenshi config check`** (new; `npm run config:check:prod` from the build) for your pipeline: it exits with a failure when the configuration would not start, and prints names, never values. `deploy-prod.sh` and the Docker job of the CI run it.
- **Small configuration files:** `COMPANY`, `SERVER`, `SUPER_ADMIN`, `DB`, `JWT` (the lifetimes), `URL_FILES`, `LOG` and the public routes of `HTTP_REQUEST` now have defaults like every other section. Nothing to do: a file that has them is read as before. The installer writes only the core and the modules you chose (`MODULES` lists what is on, and a `false` for a module that is on by default and was not chosen).
- **The installer** asks a shortcut first (`--preset=basic|saas|saas-ai|custom`) and which environments to write (`--environments=local,prod`). With `--yes` and no `--preset` it still behaves as before (`custom`, the modules you list). Running it again with `--force` on a project that has a full configuration **prunes the sections of the modules that are off** (the old file is kept as `tenshi-config.json.bak-<time>`).
- **`npm run test:modules`** (new): the tests of the core and of the modules that are on. **`npm run tenshi map`** (new): `.tenshi/map.md` and `.tenshi/map.json`; commit them, and run the command again when you add or change a module, a route, a table or a test (a test fails when the map is old).
- **Moved:** the table "module to its tests" of `Conventions.test.ts` is now `automation/ModuleTests.ts` (the test imports it). Nothing was deleted.
- **Contributing:** commits carry a `Signed-off-by` line (`git commit -s`, the DCO; there is no CLA), the CI checks it in pull requests, and there is a `CODE_OF_CONDUCT.md`. `SECURITY.md` takes reports only through the private reports of GitHub, with goals of 30, 60 and 120 days.

---
**Previous:** [Learning path](LEARNING-PATH.md) · **Next:** [Working with Claude](WORKING-WITH-CLAUDE.md) · **Index:** [Documentation index](README.md)
