# Move to a new version

> Language: **English** · Index: [Documentation index](README.md)

**Which part do I read?**

| You have | Read |
|---|---|
| 2.1 to 2.4.1 | [How to bring the new version](#17-a-project-made-from-tenshi-get-the-next-versions), and then what changes: [from 2.1 to 2.2](#18-from-21-to-22), [from 2.2 to 2.3](#19-from-22-to-23), [from 2.3 to 2.4](#20-from-23-to-24), [from 2.4.0 to 2.4.1](#21-from-240-to-241), [from 2.4.1 to 2.4.2](#22-from-241-to-242) |
| 2.0 | [From 2.0 to 2.1](#16-from-20-to-21) first, and then the row above |
| 1.x, or an early 2.0 development build | From [section 0](#0-recommended-order) to the end |

Each line says: what it was, what replaces it, and what you do. The [CHANGELOG](../../CHANGELOG.md) has everything. **Make a [backup](DEPLOYMENT.md#backups) first**, whichever the version.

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
- [16. From 2.0 to 2.1](#16-from-20-to-21)
- [17. A project made from Tenshi: get the next versions](#17-a-project-made-from-tenshi-get-the-next-versions)
- [18. From 2.1 to 2.2](#18-from-21-to-22)
- [19. From 2.2 to 2.3](#19-from-22-to-23)
- [20. From 2.3 to 2.4](#20-from-23-to-24)
- [21. From 2.4.0 to 2.4.1](#21-from-240-to-241)
- [22. From 2.4.1 to 2.4.2](#22-from-241-to-242)
- [23. From 2.4 to 2.5](#23-from-24-to-25)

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
- Multi-tenant mode: `TENANCY.MODE = "multi"` after `npm run tenancy:to-multi -- --strategy=shared` (one organization for everybody) or `--strategy=per-user` (one per customer); see "Which one do I pick?" in [PRODUCT-SHAPES](PRODUCT-SHAPES.md) (section 3).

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
- `/user/edit` on your own account no longer changes role, status, email or password (not even for the super admin): the last two have their own routes, which ask for the current password. An admin (level 80) can edit users of a lower level. Registering without `role_code` gets the `is_default` role (before: 400), and a role in the body is no longer forced.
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
- **Refresh tokens (apps of 1.x).** `JWT.REFRESH_TOKEN.ROTATE` is **on by default**: `POST /auth/refresh_token` answers a new `refresh_token` and the old one stops working, so an app must save the new one of every answer (using an old one again closes the session). If your apps of 1.x do not save it yet, set `JWT.REFRESH_TOKEN.ROTATE` to `false` while you update them, then turn it on. The route of 1.x `GET /refresh_token/{refreshToken}` is **off by default** (it answers `404`): if your apps of 1.x still use it, set `AUTH.LEGACY_GET_REFRESH` to `true` while you update them to `POST /auth/refresh_token`; `config check --production` warns while it is on. It is removed in 3.0.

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

## 16. From 2.0 to 2.1

2.1.0 is a minor version: a 2.0 client keeps working with the default settings, and every change of behaviour is behind a setting. Run `npm run migration:run` (new columns: `user_sessions.refresh_token_hash`, `previous_refresh_hash`, `refresh_rotated_at`, `refresh_successor`; `permissions.scope`; `logs.api_key_id` and `audit_logs.api_key_id`).

- **Rotation of the refresh token.** New `JWT.REFRESH_TOKEN.ROTATE`, **on by default**: `POST /auth/refresh_token` also answers a new `refresh_token`: the client must save it, because the old one stops working and using it again closes the session. `JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS` (default 10) lets two refreshes at the same moment end on the same token. `AuthService.refresh` now answers `{ accessToken, refreshToken }`. `config check` warns while it is off. A session with no stored hash is closed at its next refresh (the person logs in again).
- **`GET /refresh_token/{refreshToken}` is the route of 1.x (the token in the URL), off by default.** `AUTH.LEGACY_GET_REFRESH` (default `false`) answers `404`; set it to `true` only while your apps of 1.x move to `POST /auth/refresh_token` (it then answers `Deprecation` and `Link` headers). `config check --production` warns while it is on. It is removed in 3.0.
- **`GET /me/context`.** New: the user, role, organization, permissions, `ui` keys, modules, tenancy mode and preferences in one call. Nothing to do.
- **The admin of an organization.** In `multi` mode the `admin` role becomes the administrator of one organization (level 60, only `organization` permissions); `organization.close` is now only the owner's, and the owner can transfer the organization (`POST /organization_member/:id/transfer_ownership`, permission `organization.transfer`). `npm run tenancy:to-multi` gives the admin role this shape when you move a project from `single` to `multi` (it writes a backup first); the app warns at start while a `multi` project still has the old shape. `tenancy:to-single` now asks for `migrate to single`. Single mode: nothing to do. A module of your own may declare `scope` in its permissions; without it the scope follows `tenantEntities` (see [roles and permissions](modules/roles-and-permissions.md)).
- **Lists.** Every `get_all` of the core takes `sort`, `order`, `q` and simple filters. A `sort`, `order`, `q` or filter value the list does not allow is ignored, as before, and now named in a `Warning: 299` header: nothing breaks. The lists of roles, plans and coupons now include the `pagination` block. A route of your own uses `setListQuery(defineListSpec(...))`.
- **Several API keys.** New `SERVER.API_KEYS`; `SECRET_API_KEY` keeps working. Make one key per client with `npm run tenshi apikey create -- --name="Web"` and hand them out; revoke one with `apikey revoke <id>`.
- **Examples in the OpenAPI document.** Run `npm run contract` if your app adds routes of its own: every operation now carries an example (a test fails without it), and `GET /openapi.json`, the Postman collection and the TypeScript client change.
- **Passwords and emails.** The password rule accepts any symbol (anything that is not a letter, a digit or a space: `- _ . + = ~ ? ¡ €`...), 8 to 128 characters, with a lowercase letter, an uppercase letter and a digit; letters count in any alphabet (`ñ`, `á`) and spaces are allowed but are not a symbol. The email rule is more exact: at most 254 characters, 64 before the `@`, no dot at the start or the end of the name, no two dots in a row, and a domain with a TLD of 2 letters or more. The email rule lives in `tenshi/data/json/regex.json` (`EMAIL_REGEX`; the password rule moved to `AUTH.PASSWORD_POLICY`, see the next item); an entry may now have `flags`, `minLength` and `maxLength`, and code that reads a rule with `getRegex` builds the expression with `toRegExp(rule)`. If your app has its own `regex.json` (`URL_FILES.REGEX_JSON`), copy the email entry or delete it from your file to use the one of the framework. **The login no longer checks the complexity**: only that the password is not empty and has at most 128 characters (a longer one answers like a wrong password). An account made under an older, weaker rule keeps entering, and the error does not reveal the rule. The email of a body is trimmed and its domain lowered before it is validated and saved (register, login, forgot password, recover user, create and edit user, invitations). `npm run setup`, `config check` and the production guard check `SUPER_ADMIN.USER_EMAIL` and `SUPER_ADMIN.PASSWORD` with these rules and say what is missing (never the value): `setup` used to be able to create an administrator that could not log in; the start of the server now skips one that breaks the rules and warns. A failed regex validation answers the text of the rule (it used to answer `Message Missed : ...`). The OpenAPI document shows `pattern`, `minLength` and `maxLength` (and `x-pattern-flags`) on the email and the password of register, create and edit user, reset password and invitations: run `npm run contract` if your app has routes with `setRegexValidation`.
- **Password policy (`AUTH.PASSWORD_POLICY`).** The rules of a password are no longer one regex: they are keys of the configuration (`MIN_LENGTH` 8, `MAX_LENGTH` 128, `REQUIRE_LOWERCASE`, `REQUIRE_UPPERCASE`, `REQUIRE_DIGIT`, `REQUIRE_SYMBOL`, `BLOCK_PERSONAL_INFO` and `BLOCKLIST_FILE`). A refused password answers `400` with `data: { "field": "password", "rules": [...] }` (codes `too_short`, `too_long`, `missing_lowercase`, `missing_uppercase`, `missing_digit`, `missing_symbol`, `contains_personal_info`, `common_password`, `custom_rule`), and `GET /auth/password-policy` (public, with the API key) gives the rules to a form. Tenshi ships **no list of passwords**: set `BLOCKLIST_FILE` or register your own `PasswordBlocklist` (see [the password policy](modules/auth.md#the-password-policy)). **What was removed:** the entry `PASSWORD_REQUIRED_REGEX` of `tenshi/data/json/regex.json` (the framework file no longer has it). **What to do:** nothing with the defaults. If your project has its own `regex.json` with a `PASSWORD_REQUIRED_REGEX` you changed, it still applies as the rule `custom_rule` (the one of Tenshi 2.0 is ignored); move your rules to `AUTH.PASSWORD_POLICY` and delete the entry (`config check` warns while it is there). A front end that checked the password with a pattern should read `GET /auth/password-policy` or the new `pattern` of the OpenAPI document (run `npm run contract` if your app has routes with `setRegexValidation`). `BLOCK_PERSONAL_INFO` is on by default: a password that holds the name or the email of the person is now refused; set it to `false` to keep the old behaviour. The login still checks no rule except the limit `MAX_LENGTH`.

- **`/me/profile` and `/me/password` (your own account).** New routes for the logged-in user, with no permission: `GET` and `PUT /me/profile` (`first_name`, `last_name`, `phone_number`, `language`, `profile_picture_url`) and `POST /me/password` (`current_password`, `new_password`; the other sessions end, this one goes on). `PUT /user/edit` still needs `user.update`: point the "my account" screens of your front end to the new routes. Nothing to run. New: event `user.profile_updated`, `via: "change"` in `user.password_changed`, the session end reason `password_changed` and the email template `passwordChangedEmail` (copy it to `src/` to restyle it).
- **Emails you can read in local development (`EMAIL.PROVIDER: "outbox"`).** New provider that sends nothing and saves each email as `.html` and `.eml` in `EMAIL.OUTBOX_DIR` (default `./.tenshi/outbox`, in `.gitignore`), so you can click the confirmation or reset link. It is the recommended way to test emails in local (Mailpit, run by you, is the external alternative). The production startup guard refuses it and `config check` says why. What to do: nothing; for local work set `TENSHI__EMAIL__PROVIDER=outbox`.
- **A clear login, without enumeration.** A wrong password and an unknown account still answer the same 401. **Only with the right password** the login now says why it cannot enter: 403 `data: { reason: "account_not_confirmed" }`, 403 `account_suspended`, 401 `account_locked` (with `Retry-After`; before it was said to anyone who tried a locked account, now a wrong password on a locked account gets the generic 401). **What changed for your front end:** read `data.reason` instead of guessing from the text. New `POST /auth/resend_confirmation { email }` (public, always the same 200, limited per email and per IP: `AUTH.RESEND_CONFIRMATION`). New `AUTH.REQUIRE_EMAIL_CONFIRMATION` (default `true` = as before) and `AUTH.REGISTRATION_ENABLED` (default `true`; `false` closes `POST /auth/register` with 403 `registration_disabled`). `config check --production` warns while confirmation is off. `UserRepository.getUserByEmail(entity, onlyActive = true)` takes a second argument (the login passes `false`).
- **`data.reason` in the errors of `/me/password`.** The 400 of a wrong current password carries `data: { reason: "current_password_wrong" }`, the one of the same password `same_as_current`, and the 429 of a locked account `account_locked` (a client that checked `data === null` must read the reason). In `answerRuleError` a `RuleTable` entry may now be `{ status, key, reason }`: use it in the errors of your own rules.
- **Policy of sessions (`AUTH.SESSIONS`).** New `MAX_PER_USER` (default `0` = no limit, as before) and `ON_LIMIT` (`close_oldest` or `refuse_new`, which answers 409 `too_many_sessions`). Closed sessions end with the reason `session_limit` and a security event each; `GET /me/context` has `sessions`. A login that finishes in your own code with `SessionService.issueSession` follows the policy and may throw `SessionLimitError` (answer it with `SESSION_LIMIT_RULES`).
- **Change of email (`POST /me/email`).** New routes `POST /me/email` and the public link `GET /me/email/confirm/:token`, with the new columns `users.pending_email`, `pending_email_token_hash` and `pending_email_expires_at` (**run `npm run migration:run`**), three email templates (`emailChangeConfirmEmail`, `emailChangeRequestedEmail`, `emailChangedEmail`; copy them to `src/` to restyle), the events `user.email_change_requested` and `user.email_changed` (security events), the session end reason `email_changed` and `AUTH.EMAIL_CHANGE_TTL_MINUTES` (60). `GET /me/profile` shows `pending_email`. If your config lists the public routes by hand, add `/me/email/confirm/:token` to `REQUEST_WITHOUT_JWT` and `REQUEST_WITHOUT_API_KEY` (a config without the list gets it by itself).
- **News emails, unsubscribe and delivery (`users.email_status`).** New column `email_status` (`ok`, `unsubscribed`, `bounced`, `complained`; **run `npm run migration:run`**). `IEmailOptions` has `category` (`transactional` by default, or `news`) and `headers`; `EmailService` does not send what the state of the address does not allow and counts it (`EmailService.metrics()`). **What changed:** `POST /email/send_email_all_users` now sends as `news` (it skips who unsubscribed and carries the `List-Unsubscribe` headers); every other email is `transactional` and goes as before, except to an address that bounced. New public routes `GET` and `POST /email/unsubscribe/:token`, `POST /email/resubscribe/:token` and `POST /email/webhooks/:provider` (Resend, signed with Svix: set `EMAIL.RESEND_WEBHOOK_SECRET`), the switch `news_emails` in `PUT /me/profile`, the event `user.email_status_changed`, and `IEmailWebhookProvider` for another provider. See [Notifications and email](modules/notifications-and-email.md).
- **`GET /app/capabilities`.** New public route (API key, no JWT; kept for 5 seconds) that says what the backend offers: registration, confirmation of the email, password recovery, 2FA, the social login providers, tenancy, the policy of sessions, news emails and the languages. Nothing to do; point the sign-in screens of your front end to it.
- **The public routes of your configuration.** `SECURITY_ROUTES_WITHOUT_JWT` (and `..._WITHOUT_API_KEY` for the links of the emails) now also has `/auth/resend_confirmation`, `/app/capabilities`, `/me/email/confirm/:token`, `/email/unsubscribe/:token`, `/email/resubscribe/:token` and `/email/webhooks/:provider`; a config without those entries gets them at start.
- **Emails with the design of your brand, for every flow.** Every email now comes from one base layout and a catalog of 20 emails (`tenshi/services/EmailServices/EmailCatalog.ts`), with a plain-text part, a dark mode and the same look. **What was removed:** the HTML files `registerEmail.html`, `registerExistingEmail.html`, `forgotPasswordEmail.html`, `recoverUserByEmail.html`, `passwordChangedEmail.html`, `emailChangeConfirmEmail.html`, `emailChangeRequestedEmail.html`, `emailChangedEmail.html` and `genericTemplateEmail.html` of `tenshi/templates/` (only `activeAccountPage.html` stays), and their keys in `emailMessages.<language>.json` (the `...Link` keys and the old `general...` keys). **What replaces them:** `renderEmail(id, language, variables)` and `sendTemplatedEmail(...)`, with the texts of the new keys (`<id>Subject`, `<id>Title`, `<id>Message`...). **What to do:** nothing if you did not copy those files. If you copied one to `src/` to restyle it, delete the copy and set `EMAIL.BRAND` (name, logo, accent color, header color, footer); for a text of your own, put the same keys in your own `emailMessages` files. A `Notification.email_template` with `genericTemplateEmail` now uses `notificationEmail`; a name that is not in the catalog is still an HTML file of yours rendered with `getEmailTemplate`. The constant `ConstTemplate.GENERIC_TEMPLATE_EMAIL` is now `"notificationEmail"`.
- **The buttons of the emails lead to your front end (`EMAIL.LINKS`).** Before, the confirmation and the email change links opened a route of this server. Now they open `COMPANY.FRONT_END_HOST` plus a path (`/confirm/{token}`, `/reset-password/{token}`, `/confirm-email/{token}`, `/unsubscribe/{token}`, `/accept-invitation/{token}`), and the page of the front end reads the token and calls the route of the server. **What to do:** if your front end has those pages, nothing (change the paths in `EMAIL.LINKS` if yours differ). **If you have no front end, set `EMAIL.LINKS.MODE` to `"backend"`**: the links are the routes of the server, as in 2.0. `config check` warns when the mode is `"frontend"` and `COMPANY.FRONT_END_HOST` is not an address.
- **The confirmation routes answer JSON when asked.** `GET /confirmation_register/:token`, `GET /active_user/:token` and `GET /verify_forgot_password/:token` answer JSON with `Accept: application/json` (the last one `{ reset_url }`); without that header they answer as before. Nothing to do.
- **New emails and settings.** Welcome (`EMAIL.WELCOME_EMAIL`, off), a new device (`EMAIL.NEW_DEVICE_ALERT`, off), and, always on, an account created by an admin (with a link to choose the password), 2FA on and off, account locked and account deleted. The emails of security, the lock and the deletion are sent without any setting: they are a courtesy and a failure never breaks the request. `DELETE /me/email` cancels the pending change of email. `npm run tenshi email preview` writes all the emails to a folder to review the look. Run `npm run contract` if your app has its own routes.
- **Notifications, done right. Run `npm run migration:run`** (`notifications.type` becomes `varchar(40)`, data kept; new column `notifications.is_system`, set to 1 for `WELCOME`; `down` goes back). **What was removed:** the fixed enum of `type` (`APPOINTMENT`, `APPOINTMENT_CREDIT`, `GENERAL`, `SYSTEM`). **What replaces it:** `NOTIFICATIONS.TYPES` in the configuration (default `GENERAL`, `SYSTEM`, `SECURITY`, `BILLING`). **What to do:** if your project used `APPOINTMENT` or `APPOINTMENT_CREDIT`, add them to your `NOTIFICATIONS.TYPES`; otherwise creating or editing a notification with them answers `400` `data: { reason: "invalid_type", field: "type" }` (existing rows keep their type). New rules: the `code` cannot change after creating (`code_immutable`, `field: "code"`; the same code is fine) and a notification with `is_system` cannot be deleted (`system_notification`; its texts can be edited). The answers carry `is_system`. New routes: `GET /usernotification/mine` (only the caller's, newest first, paginated), `GET /usernotification/unread_count`, `PUT /usernotification/mark_read?id=`, `PUT /usernotification/read_all` (never another user's: a foreign id is a `404`) and `POST /notification/send_test { code }` (sends it to the caller; `NOTIFICATIONS.TEST_RATE_LIMIT`). `GET /app/capabilities` has `notifications { types, email_templates, languages }`. The OpenAPI document now carries `description` and real `example` values per field (an entity declares them in `static apiDocs`, see [Notifications and email](modules/notifications-and-email.md#documenting-the-fields-of-an-entity)), the edit body of a notification (`NotificationEditInput`) has no `code`, and the rows of `GET /document/get_all` are typed. Run `npm run contract` if your app has its own entities.
- **Booleans are booleans. If your code compared a flag with `0` / `1`, now it gets `true` / `false`.** The TINYINT columns that an entity declares as `boolean` (`is_deleted`, `is_active`, `required_send_email`, `two_factor_enabled`...) used to come out of the database as `0` / `1`, while the contract (`openapi.json`) said `boolean`. A shared TypeORM transformer (`tenshi/entity/booleanTinyint.ts`) now reads 0/1 as `false`/`true` (null stays null) and writes `true`/`false` as 1/0; writing `0` / `1` still works. What to change: any `=== 1`, `=== 0` or `== 1` on those fields, and the code that reads them from `getRawMany()` or `query()` (those do not go through the entity: convert there). New modules made by `npm run tenshi generate` already use it; add `transformer: booleanTinyint` to your own boolean columns. The test `test/e2e/ContractResponses.e2e.test.ts` checks real answers against `openapi.json`.
- **`WELCOME` notification. Run `npm run migration:run`** (`SeedWelcomeNotification`): it creates the notification `WELCOME` (`is_system = 1`, in-app only, no email) when the database does not have it, and marks an existing one as `is_system`. It can run again and keeps what the project edited. From now on every new user gets the welcome notification; edit its texts with `PUT /notification/edit`.

- **What the front end needs. Run `npm run migration:run`** (`InvitationResend`: `organization_invitations.resend_count`, `last_sent_at`; `OrganizationClosing`: `organizations.closing_at`, `closing_requested_by`, `closing_subscription_id`; `SubscriptionRetries`: `subscriptions.renewal_attempts`, `trial_notified_at`). They only add columns and can run again. **What changed for you:**
  - `DELETE /organization/delete` no longer always closes at once: with a paid period ahead it answers `status: "closing_scheduled"` and `closes_at`, and the organization closes on that day (job `tenshi:organization-closings`). Read `status` before you tell the user it is closed. `OrganizationService.close` moved to `organizationClosingService().close` (the shared instance is made on first use).
  - The invitation routes now send the email (`send_email`, default `true`) and answer `token`, `accept_url` and `email_sent`; pass `send_email: false` to keep the old behavior of only getting the link.
  - **The job `tenshi:subscriptions` runs every 60 minutes, not every 10.** Set `PLANS.MAINTENANCE_INTERVAL_MINUTES` (live) if you need another pace. **A failed renewal is now retried** on the days of `PLANS.RETRY_DAYS` (default `[1, 2]`; `[]` keeps the old behavior of never retrying), and the owner gets a notice; set `PLANS.TRIAL_NOTICE_DAYS` to `0` to turn the trial notice off.
  - `ModuleJob.cron` and `JobDefinition.cron` accept a function (read again at every reload). A string keeps working.
  - New configuration: `TENANCY.INVITATION_MAX_RESENDS`, `PLANS.RETRY_DAYS`, `PLANS.TRIAL_NOTICE_DAYS`, `PLANS.MAINTENANCE_INTERVAL_MINUTES` (all live, see [CONFIGURATION](CONFIGURATION.md)). The permissions of `defineModule` accept `texts`.
  - Answers: the subscription has `trial_ends_at`, `next_retry_at`, `grace_ends_at`, `renewal_attempts`; the organization list has the counts and the plan list has `active_subscribers` and `trial_subscribers`; every refusal of the organization routes has `data.reason`. The answers of organizations and billing are typed in `openapi.json`: run `npm run contract` and rebuild your client. New routes: `POST /me/subscription/resume`, `GET /me/subscription/change/quote`, `POST /organization_invitation/:id/resend`, `GET /organization/close_preview`, `POST /organization/close_undo`.


- **What a SaaS needs from the backend. Run `npm run migration:run`** (`TrialOwnerAccount`: `billing_trials.owner_account_id` and its unique index, filled from the existing rows, nothing deleted; `OrganizationRoles`: `roles.org_editable`, `roles.based_on`, `roles.scope_key` and the unique index `(scope_key, code)` instead of `code`; `down` refuses to run while a company has roles of its own).
  - **`info` and `message` are English only.** `messages.es.json` and the `Accept-Language` translation of the answers are gone: the text is for developers and can change. **Read the stable codes**: `data.reason` (the rule that refused: `last_owner`, `seats_limit`...) and `data.errors` (`[{ field, code, params? }]`, one per wrong field; codes `required`, `invalid`, `too_long`, `too_short`, `not_found`, `out_of_range`, `format`, `duplicate`; `field` is the name the client sent). The rules of the roles (`RoleRuleError`) now carry `data.reason` too. A database error no longer shows the engine's code or name: a duplicate is `409` with `errors: [{ field, code: "duplicate" }]` (or `reason: "conflict"`), a value too long or null is `400`, a broken reference is `reason: "invalid_reference"`. If your front end showed `info` to the user or switched on the Spanish text, switch on the code and write the text in your own language. The `texts` of the permissions (five languages since 2.1) and the invitation email keep following `Accept-Language`. In a project: `setRequiredFiles(values, names)` takes the names of the fields as a second argument (the generator writes it), and `messageLanguageOf` is now `contentLanguageOf`.
  - **Creating a company is an action of the account.** `POST /organization/add` no longer asks `organization.create` of the role you have *inside* the current company: it asks it of the **platform** role, then `TENANCY.USERS_CAN_CREATE_ORGANIZATIONS` (default `true`) and `TENANCY.MAX_OWNED_ORGANIZATIONS` (default `5`, `0` = no limit; **an account that already owns more keeps them**, it only cannot create another). Nothing to do unless you want a different limit. New `POST /me/organization/leave`; `GET /me/context` has `organization: null` without a company and `can_create_organization`.
  - **One free trial per owner account** (`PLANS.TRIAL_PER_OWNER_ACCOUNT`, default `true`): the migration marks only the oldest trial of each account, so an account with several companies cannot restart a trial in another one. Set it to `false` to keep one per company.
  - **Seats** (`TENANCY.SEATS`, default `true`): **a plan with the limit `members` now refuses (402 `seats_limit`)** an invitation, a new member or an acceptance past it, counting the active members plus the pending invitations. A plan without the limit is unchanged. Set `TENANCY.SEATS` to `false` to lift the cap.
  - **Roles per company** (`TENANCY.ORG_CUSTOM_ROLES`, default `false`): new routes `/organization_role` and permission `organization.role_manage` (the owner's; it can give it to the admin). The role lists now show `org_editable` and `based_on`. A role can be edited per company only while the switch is on; nothing changes for you with it off.
  - **`GET /app/capabilities` has `saas { shape, ... }`** and the installer asks for the shape (`--shape personal|team|agency`, `--custom-roles`). New keys `SIGNUP_CREATES_ORGANIZATION`, `ORG_BRANDING`, `SUB_ACCOUNTS`, `SUB_ACCOUNT_BILLING` (`ORG_BRANDING` is read since 2.1: new columns and the table `organization_retired_slugs`, migration `OrganizationBranding`, and every company gets a slug; `SUB_ACCOUNTS` is read since 2.1: migration `OrganizationAgency` adds `parent_id`, `transferred_at`, `collaborator_role` and `billing_mode` to `organizations` and the tables `organization_agency_rules` and `organization_client_assignments`; every existing company stays a normal company, and with the switch off nothing changes; migration `SessionViaAgency` (folder of the auth module, so a project without organizations has it too) adds `user_sessions.via_agency_id` and `SessionViaAgencyIndex` its index; `POST /organization/clients/{id}/transfer` takes `{ email | user_id, confirm }` and the new owner must already be an active member of the workspace; new key `TENANCY.MAX_CLIENT_WORKSPACES`). See [CONFIGURATION](CONFIGURATION.md) and [Multi-tenant](modules/multi-tenant.md), section 3.2.
- **Login providers. Run `npm run migration:run`** (`OAuthIdentityUserProvider`: a unique index `(user_id, provider)` on `oauth_identities`; **if a user already has two accounts of the same provider the migration stops, lists them and changes nothing: delete the extra rows yourself and run it again**). What changes for a client:
  - **Linking a provider is tied to the session.** The callback of a link no longer links and no longer redirects with `?linked=<provider>`: it redirects with `?code=<code>&mode=link&provider=<provider>`, and the front end calls the new `POST /auth/oauth/link/confirm` { code } (JWT) with the session that started the link. Another session gets `403` `link_session_mismatch`. **A 2.0 front end that waits for `?linked=` must be updated**; this closes a flaw (a link sent to another person attached the provider account of that person to the account of the sender).
  - **The login is tied to the client** (`GET /auth/oauth/:provider/start?client_state=<16-128 chars>` and `POST /auth/oauth/exchange` { code, client_state }). Required: `start` without it answers `400` (`invalid_client_state`), and `exchange` without it, or with another value, answers `401` (`invalid_code`). A client that does not send it must be updated. Tenshi Frontend always sends it.
  - **One account per provider.** A second one of the same provider answers `409` `provider_already_linked` (in a login by email, `?error=provider_already_linked`).
  - **The owner is told by email** (`oauthLinkedEmail`) when a provider is linked to an account that already existed.
  - **Providers are a registry.** `registerOAuthProvider()` adds your own at startup (see [auth](modules/auth.md)). `KNOWN_OAUTH_PROVIDERS` and `OAuthProviderKind` are gone from `tenshi/oauth` (use `getOAuthProviderDefinition` / `registeredOAuthProviders`; `kind` is free text); `IOAuthProvider.usesOpenIdConnect` is gone (nothing read it); `OAUTH.PROVIDERS.<NAME>.USERINFO_URL` is gone (nothing used it; a leftover key is ignored). A provider that the configuration turns on but nobody registered is a problem of `StartupGuard` in production.
  - **Stable codes.** The errors of these routes carry `data.reason` (`invalid_code`, `link_session_mismatch`, `identity_in_use`, `provider_already_linked`, `invalid_client_state`, `not_linked`, `last_login_method`, `account_disabled`, `disabled`, `unknown_provider`, `not_configured`); the redirect of the callback carries `?error=<code>`. The table is in [auth](modules/auth.md).
- **Five languages. Run `npm run migration:run`** (`NotificationVersions`: a notification has one version per language, `(code, language)` is unique instead of `code` alone, and `user_notifications.notification` is an index, no longer a foreign key; `ReceiptLanguage`: `receipts.language` holds 10 characters). Every row stays; a language written as `es-MX` or `pt` becomes `es` or `pt-BR`. What changes:
  - **`PREFERENCES.LANGUAGES` is now the five by default.** Leave only the ones you want: the people who had another get the default language. A code that does not exist (`"pt-br"`) now stops the start and says which one to write.
  - **The language of the browser at the registration** becomes the one of the account (`Accept-Language`), and the preference `language` and `users.language` always agree.
  - **Chinese and Japanese receipts need a font** (`PAYMENTS.RECEIPTS.FONTS`); without one their PDF comes in the default language.
  - **Your own texts.** `GET /notification/get_by_code` can take `language`; a template HTML of yours needs its texts in each `emailMessages.<language>.json` you turn on (what is missing comes from the default language). A `SystemNotice` of your code now takes its texts per language (`inEveryLanguage(...)`). See [Languages](modules/i18n.md).
- **Per-seat billing. Run `npm run migration:run`** (`SeatPricing` adds `plan_prices.per_seat`, `subscriptions.quantity` and `scheduled_quantity`, `subscription_changes.from_quantity` and `to_quantity`, and `subscription_periods.quantity`; `PaymentSeats` adds `payments.quantity`; `SeatRaises` adds `subscription_changes.added_seats_until` and `plan_intents.quantity`). They only add columns: your prices stay as they are (`per_seat: false`). To sell per seat, create a price with `per_seat: true` ([billing 3.12](modules/billing.md#312-per-seat-billing)). Four things change even if you do not use it: **a coupon** with Stripe or with PayPal `"automatic"` (in the purchase, in a free trial, or redeemed later) means that Tenshi renews the plan for the discounted amount, not the provider for the full one ([payments 3.5](modules/payments.md#35-per-seat-prices-at-each-provider)); a prorated charge below `PLANS.MIN_PRORATED_CHARGE` (0.50 USD) is not made and the change applies; `PUT /subscriptions/{id}` with `plan_code` on a **paid** subscription answers `409 paid_subscription` (only a complimentary plan changes there); and a browser that asks for Traditional Chinese (`zh-TW`, `zh-HK`, `zh-Hant`) gets its next language, not Simplified Chinese.
- **Texts in the language of each customer. Run `npm run migration:run`** (`PlanTranslations` adds `plans.translations`; `CreditTranslations`, `credit_packs.translations` and `credit_action_prices.translations`; `NoticeTexts`, `notifications.customized`; `RoleTexts`, `roles.texts_key`). They add columns. Nothing to do to keep working as today; to sell in several languages, add `translations` to your plans ([Languages](modules/i18n.md#your-plans-packs-and-actions-in-several-languages)). What changes:
  - **The system notices can have your own text** ([how](modules/notifications-and-email.md#the-system-notices-with-your-own-text)). Until now an edit of a notice was saved but never sent. After this update those rows go back to the text of Tenshi, so nobody suddenly receives something that was never tried: if you had edited one, copy your text before and write it again. `PUT /notification/edit` of a notice no longer accepts another type, button or template (`400` `not_editable`), because they never did anything.
  - **A notice of your own modules** that the owner should be able to rewrite needs one line: `declareSystemNotice(...)`. Without it, it is sent as your code wrote it, as before.
  - **The roles Tenshi ships** answer their name in the language of the request. If your front end compared the name of a role ("Administrator"), compare its `code`. The roles that a `roles.json` of 1.x brought keep their texts.
  - **`GET /plans` and the other answers with those texts say `Vary: Accept-Language`.** If a CDN keeps them, check that it respects that header.
- **The money always adds up. Run `npm run migration:run`** (`MoneyRules` adds the tables `period_payments`, `payment_credits` and `provider_subscription_endings` and the column `subscription_changes.paid_up_to`). It registers what was paid for the periods that are not over, moves the credit left on a subscription that ended to the current one of its owner, and the next run of `tenshi:subscriptions` asks Stripe and PayPal to end the subscriptions that had ended only in Tenshi. What changes ([billing 3.15](modules/billing.md#315-the-money-always-adds-up)):
  - **The credit of a change of plan comes from what was paid.** A customer with a coupon or a refund gets less credit than before. The quote says the same amount.
  - **`POST /me/payments/{id}/cancel` can answer `succeeded` or `unknown`**, and a `pending` payment can have a `failure_reason`. A screen that wrote "canceled" by itself has to show the status that comes.
  - **`POST /me/subscription` can answer `payment: null`, or a payment lower than the price**, when the owner has credit. Ask `GET /me/subscription/quote` for the total to show before the payment.
  - **`next_charge` is no longer `null` when the provider renews by itself.** A screen that offered "pay now" whenever `next_charge` came has to look at `charged_by` (`customer`) or `renews_automatically` (`false`); `POST /me/subscription/renew` still refuses the others.
  - **`charged_by` has a fourth value, `none`**: the credit or a coupon covers the next period, so there is nothing to pay and it renews by itself. Do not offer "pay now" there, also when `renews_automatically` is `false`. In the events, `subscription.renewal_due` comes with `amount: 0` and `subscription.trial_ending` with `chargeAmount: 0`: your own emails should not ask for a payment.
  - **Of two purchases that wait for their money, the last one that was asked stays**, whatever the order they are approved in. Before, the last one approved did.
  - **Write the billing dates with `billing.timezone`** of `GET /app/capabilities`: it is the zone of the emails and the receipts.
  - **A subscription that the provider renews stays `active` for some hours after its period ends**, until the provider answers.
  - **Buying another price of the plan the owner already has starts it now** (the time not used is credit); before, it was added after the period in course. The same price still adds one more period. A plan for life is not sold again: `409` with `data.reason: "lifetime_plan"`, in the purchase and in its quote.
  - **Refunding a payment takes back the credit it became.** You no longer have to look at `owner_credit` before a refund.
  - **If your own code called them**: `SubscriptionService.endAtProvider`, the third parameter of `endOwnerNow`, and `prorate` and `prorateWithPaidPeriod` of `Proration.ts` are gone. Ending a subscription ends it at the provider by itself.
- **Saved payment methods. Run `npm run migration:run`** (`PaymentMethods` creates the table `payment_methods` and registers the card of each subscription that has one as the principal of its owner; it deletes nothing). Nothing breaks: every change is added. What to know ([payments 3.6](modules/payments.md#36-saved-payment-methods-principal-and-backup)):
  - **Every row of `GET /me/credits/history` has `payment`** (`null` except on a `purchase` row). A client that validates the rows strictly has to accept it.
  - **`subscription.payment_method` in `GET /me/subscription` adds `wallet` and `expired`**, and it is the principal saved method when there is one of the provider of the subscription.
  - **A renewal can be paid by the backup**: the payment has `paid_with_backup: true` in its metadata. If your own code listens to `payment.succeeded`, that payment is a normal renewal.
  - **Apple Pay and Google Pay**: register each domain of the web with `npm run tenshi -- payments stripe-domain <host>`, or set `PAYMENTS.PROVIDERS.STRIPE.WALLETS` to `false`.

## 17. A project made from Tenshi: get the next versions

Your project keeps the history of Tenshi, so a new version is a merge. `tenshi-new` leaves the remote `tenshi` ready; in a clone made by hand, add it once with `git remote add tenshi https://github.com/fabian7593/Tenshi-Backend.git`.

Commit your work first, and do it on a branch:

```bash
git fetch tenshi --tags
git tag --sort=-v:refname        # the newest version is the first one
git switch -c tenshi-2.5.1
git merge v2.5.1
npm ci
npm run tenshi migrate status    # what the new version adds to the database
npm run tenshi migrate run
npm run contract
npm run typecheck
npm run test:modules
```

- **Conflicts are rare if you never edit `tenshi/`:** your code is in `src/`. In `tenshi-config.json` and `package.json` keep your values and add the new keys. `openapi.json`, the Postman collection, the client and `.tenshi/map.md` are generated: take either side and run `npm run contract` and `npm run tenshi map`.
- **A conflict in a file of Tenshi that you did not mean to change** (a comment, the order of the lines, a correction you sent and that came back with the new version)? Take the one of Tenshi: `git checkout --theirs <file>` and `git add <file>`.
- **On Windows git says "Your local changes would be overwritten by merge" and you changed nothing?** They are the line endings (`core.autocrlf`): git has not looked at those files again. Run `git status` once; when it lists nothing, repeat the merge.
- **Read the CHANGELOG** of the versions you skip, and make a backup of the database before `migrate run`.
- **The web goes to the same version**, in its own folder and in the same way (`https://github.com/fabian7593/Tenshi-Frontend.git`). Then bring the contract of your backend with `npx tsx scripts/tf.ts contract sync --from=../backend`.
- Something fails? `git merge --abort` before the commit, or go back to your branch: nothing changed there.

## 18. From 2.1 to 2.2

2.2.0 is a minor version. Merge it (section 17) and run the migrations: two columns more in the table of the lists (`translations`, `position`), and the table `leads` only when you turn that module on.

- **Your tables do not change.** The type `date` of the generator makes a day (`DATE`) from now on; a table made with 2.1 keeps its `DATETIME`. For a new column with an hour, write `datetime`.
- **A field that was a free text can become a list** without moving the rows: put the values you already have as options, and `static choices` in the entity (`docs/en/core/modules-and-generator.md`). A row with an old value that is not in the list can still be saved: only a new value is checked.
- **A table where each person has their own rows** is `--personal` from now on. A table made with 2.1 does not change. To convert one, add three things by hand: `personalEntities: [Habit]` in its module, `grantOwn: ["client"]` in its permissions and `.setOwnerField("user_id")` in its routes. The permissions of a database that already runs are not given again: give them to the client role with `PUT /roles/:code/permissions` and the scope `own`.
- **A unique value (`!`) is unique inside each company or person** from now on, and a deleted row gives it back. **Look at the tables with `--tenant` you made with 2.1:** their unique values are unique in the whole application, so one company blocks the others. A table does not change by itself: write a migration with the name the index already has. It adds the column and replaces the index; it moves no row.

  ```ts
  // The migration (uniquePerOwner is in @TenshiJS/persistance/MigrationHelpers)
  await uniquePerOwner(queryRunner, "invoices", "organization", "UQ_invoices_number", ["number"]);

  // The entity: without `unique: true` in the field, and with this
  @Index("UQ_invoices_number", ["scope_key", "number"], { unique: true })
  // ...
  @Column({ type: "varchar", length: 140, nullable: true, generatedType: "STORED", asExpression: "if(`is_deleted`,null,coalesce(`tenant_id`,''))", insert: false, update: false, select: false })
  scope_key: string | null;
  ```

  Instead of `organization`, a personal table uses `person` (and `user_id` in the expression), and one with both, `organization_person`. `scopeKeyExpression(owner)` gives the text of `asExpression`.
- **Is `MODULES.preferences` false in your configuration?** The shortcuts of the installer of 2.1 left it off, and with it off **no notice was sent** (the welcome, the payments, the plan). It is fixed: they are sent. Turn it on (`npm run tenshi module enable preferences`, then `npm run migration:run`) so each person can choose their language and which notices they want.
- **An AI without companies?** Write in `AI.RULES.DEFAULTS.BUSINESS` what your product does, in one line: the AI only helps with that, and without it the check of the questions could stop good ones.
- **`CHANGE_ME` in `.env` is a value that is missing.** Before, a provider with it counted as ready and failed when somebody paid. Run `npm run tenshi config check` to see which keys you still have to write.
- **`udcTypes` still works.** Use `udcLists` instead when a person edits the list: it has its name in each language.
- **`POST /udc/add`** no longer needs `code` nor `value1`. What you send today keeps working.
- **The landing page** is in the web; the backend only keeps the contacts, with `MODULES.leads` ([guide](modules/leads.md)).

## 19. From 2.2 to 2.3

2.3.0 is a minor version: a 2.2 project on MariaDB or MySQL keeps working without a change, and it has no new migration.

- **PostgreSQL and SQL Server work.** Until 2.2, `postgres` and `mssql` were accepted in `DB.TYPE` but the migrations did not run on them. To start a new installation on one: `npm run tenshi init -- --db-type=postgres` or `--db-type=mssql` ([Choosing the database](DATABASES.md)).
- **Your migrations and queries do not change.** Tenshi translates them. After you change the engine, look at the SQL that your own code has: what only MariaDB understands needs another form ([the four rules](DATABASES.md#you-write-the-sql-once)).
- **The data does not move by itself** from one engine to another.
- **Did you use one of them with `DB.SYNCHRONIZE: true`?** Start with a new, empty database: its tables were not the ones of the migrations.

## 20. From 2.3 to 2.4

2.4.0 is a minor version: a 2.3 project keeps working without a change, and it has no new migration. The tables you already have do not change: neither who sees them nor what a plan allows. What follows is for when you want it in one of them.

**Your team sees a table you already have.** Do it on a screen: **Platform › Roles › Member**, and turn on what they may do. Nothing to program. `memberAccess` is for new tables: it is given once, when the app starts with the table for the first time.

**A plan limits a table you already have.** Two places of its module:

```ts
// The routes: in /add and in /add_multiple, before .build()
.spendQuota("orders_per_month")

// defineModule: the name people read when they reach it
planLimits: [{ metric: "orders_per_month", texts: { en: { name: "Orders" }, es: { name: "Pedidos" } } }],
```

Then put its number in each plan ([the guide](core/modules-and-generator.md#how-many-a-plan-allows)). A limit of how many can exist (`brands`, without `_per_month`) also needs `.returnQuota("brands")` in `/delete` and `/delete_multiple`, and starts at zero: the rows from before do not count. If you had `requireQuota` in the route of one, take it out when you put `.spendQuota`: with both, each row counts twice.

**`--tenant` gives its members the access `read` from now on.** Before, an invited person did not see the new table. If you want the old way, add `--member-access=none`.

**A module of yours with tables of the company and tables of everybody?** Write `scope: "organization"` or `scope: "platform"` in each permission of its `defineModule`. The generator writes it from now on. Without it, the permissions of a module with a table of the company all reach the administrators of the companies.

## 21. From 2.4.0 to 2.4.1

2.4.1 corrects one thing: a company that changed hands went on charging the card of who left. It has no new migration. From now on that card is removed in the hand-over, the plan goes on until the day it is paid, and the new owner is told ([how it works](modules/payments.md#36-saved-payment-methods-principal-and-backup)).

**Companies that changed hands before.** The update does not touch them, so look at them once: **Platform › Audit log** has them as "Handed over a company". In each one, its owner of today does this in **Subscription › Payment methods**:

1. They add their card and make it the principal.
2. They remove the one of the owner before.

If Stripe or PayPal renews that plan by itself, it charges the account of who paid it the first time. There, the owner of today cancels the subscription, which runs until the day already paid, and subscribes again with theirs.

**You wrote your own text for `ORGANIZATION_OWNER_NOW` or `ORGANIZATION_OWNER_BEFORE`?** Put `{details}` in it. Tenshi says there what happened to the card and until when the plan runs.

**You listen to `organization.ownership_transferred` or `organization.client_transferred`?** They have one field more, `payment`. The rest is the same.

---
**Previous:** [Learning path](LEARNING-PATH.md) · **Next:** [Working with Claude](WORKING-WITH-CLAUDE.md) · **Index:** [Documentation index](README.md)

## 22. From 2.4.1 to 2.4.2

2.4.2 makes the tests of Tenshi independent of your configuration. It has no new migration and no new key.

**You changed a test of Tenshi so that it passed with your configuration?** Take the version of Tenshi when you merge: it no longer reads your `tenshi-config.json`. If you kept test keys in a file of your own because yours are in `.env`, you no longer need it.

**A test of a module of yours needs your language, your plans or your roles?** From now on the tests run on the sample configuration, so say that this one uses yours. Write this line before the others ([how it works](TESTING.md#the-configuration-of-the-tests)):

```ts
import '../support/projectConfig';
```

**You run the tests that need a database?** `npm run test:setup` creates and updates their two databases. The names and the passwords stay where they were (`.env.test`, or the file of `TENSHI_ENV_FILE`).

**Your secrets are in `.env`?** The server now applies a change of `tenshi-config.json` without a restart. There is nothing to do.

## 23. From 2.4 to 2.5

2.5 brings [the newsletter](modules/notifications-and-email.md#33-the-newsletter-news-only-for-who-says-yes) and corrects what the first project built on Tenshi found. It has no new migration, and everything new is off until you turn it on.

**You want a newsletter?** `npm run tenshi config set -- EMAIL.NEWSLETTER.ENABLED=true`. Before you do it in a project with customers, know this: **nobody is subscribed on that day**. Nobody is counted as a yes for not having unsubscribed; the web asks each person once. Update the web first (2.5 too), because it has the box and the question.

**You already ask for a consent with `EMAIL.ANNOUNCEMENT_CONSENT`?** It works as before. From now on the switch of the news and that consent move together: who turns the news on gives the consent, and who takes it back stops getting them.

**Your front end reads `plan_intent` of `GET /me/context`?** It has one more field, `has_plan`. When it is `true`, do not send the person to choose a plan: they have one. The web of Tenshi does it already.

**You wrote the routes of your modules in `PUBLIC_ROUTES` or `LOGIN_ONLY` of `test/e2e/RouteAccess.e2e.test.ts`?** Move them to `openRoutes` of your module ([how](TESTING.md#who-may-call-what-and-who-reaches-what)) and take the test of Tenshi as it comes: the next update will not touch your list. Merge 2.5.1 or newer for this: the test of 2.5.0 did not read the paths that your project opens, so a public route of yours could not pass.

**You added the notices of your module by hand because they were missing in the Notifications screen?** Remove that code. At each start, the notices are saved once every module is loaded, whatever their order.

**Your own code reads with `dataSource.query` inside a transaction?** Change it for `readerInCourse(dataSource).query` ([why](core/transactions-and-concurrency.md#5-what-it-protects)). With many requests at once, a second connection could stop the server; now the one that waits more than 50 seconds gets an error.

**You use a local AI that takes more than five minutes to answer?** Raise `AI.TIMEOUT_MS` and it waits. Before, Node cut the request at five minutes.
