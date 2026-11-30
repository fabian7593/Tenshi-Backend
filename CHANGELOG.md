# Changelog

All notable changes to Tenshi are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

How to move a project from 1.x to 2.0: [docs/en/UPGRADING.md](docs/en/UPGRADING.md). Configuration keys: [docs/en/CONFIGURATION.md](docs/en/CONFIGURATION.md).

## [2.0.0] - 2026-11-30

Tenshi 2.0 turns the framework into a set of modules you turn on and off, splits the framework from the application, and adds the pieces a SaaS needs: organizations, plans, credits, AI agents, search, uploads and a generated API contract.

### Added

- **Roles and sessions**
  - Roles and permissions live in the database (`/roles`), seeded from the permissions each module declares in `defineModule`. Managed with `npm run roles:import` for old `roles.json` files.
  - Anti-escalation: giving a role requires holding all of its permissions.
  - `user_sessions`: list and close sessions, token revocation shared by every process (`JWT.REVOCATION_STORE`), `GET /me/permissions`.
- **Multi-tenant** (`TENANCY.MODE = "single" | "multi"`): organizations, members and invitations; the repository filters by tenant and **fails closed** (`TENANT_REQUIRED`); same schema in both modes; `npm run tenancy:to-multi` and `to-single` with backup and typed confirmation.
- **Billing**
  - Plans, prices and coupons in the database (`/plan`, `/plan_price`, `/coupon`); change of plan, free trial once per account, coupon redemption.
  - Payments with mandatory `Idempotency-Key`, the `unknown` state and reconciliation, refunds, and providers behind one interface.
- **AI credits** (`MODULES.credits`): append-only ledger, reservations, lots, packs and rates; `402` when there are not enough credits.
- **Cache**: one `CacheStore` abstraction with memory and Redis (`ioredis`, optional), tags, single-flight, ETag/HTTP cache rules and cross-process invalidation stamps.
- **Uploads**: resumable uploads (tus) to local disk or S3, signed URLs, `Range` downloads, CSV importer, text extraction (PDF, DOCX).
- **Providers and tests**
  - Payment, AI and storage adapters follow the current official APIs: Stripe pinned with `Stripe-Version`, PayPal webhook posted back byte for byte, `max_completion_tokens` for OpenAI, no sampling parameters for the newest Claude models, cache and thinking tokens counted, streaming for Anthropic and Gemini, S3 checksums off for S3-compatible endpoints (see [UPGRADING](docs/en/UPGRADING.md), section 14).
  - End-to-end journeys (`test/e2e/Journey*.e2e.test.ts`), `npm run load` (autocannon) and a CI with a generated database user, the contract check, a Docker job and newman.
- **API contract and tooling**
  - OpenAPI 3.1 document generated from the code (`GET /openapi.json`, Swagger UI), generated Postman collection and TypeScript client, all produced by `npm run contract`.
  - Generator (`npm run tenshi generate`, from flags or from a JSON spec, with `--dry-run`), project installer (`npm run tenshi init`), and the agent skills in `.claude/skills` plus `AGENTS.md`.
- **AI**
  - Agents: resumable runs (`POST /ai/runs`) with events, limits, pause and approval; draft-verify-refine sample agent.
  - Embeddings (local ONNX model or provider) and RAG with hybrid search (full text plus vectors, RRF) and mandatory citations.
  - Prompt registry with versions and A/B testing, and evals (`npm run evals`).
  - Guardrails covering the OWASP LLM Top 10: prompt-injection fencing of tool results, output checks and limits.
- **MCP**: an MCP server (`POST /mcp`, tools are declared routes) and an MCP client with encrypted credentials and SSRF protection.
- **Deployment**: a native Node cluster (`npm run start:cluster`; `scripts/cluster.js`, `scripts/native-cluster.js`) with optional pm2, `GET /ready`, graceful shutdown, and a Docker image that runs two processes by default. See [docs/en/DEPLOYMENT.md](docs/en/DEPLOYMENT.md).
- **Quality**: `npm run lint` (ESLint rules for aliases and layers), convention tests (`test/unit/Conventions.test.ts`), SQL injection guard test, contract checks, and CI on Node 22, 24 and 26 with MariaDB 11.8.
- **Documentation**: guides for every module, architecture decision records (`docs/en/adr`), glossary, learning path, configuration reference and this changelog.
- **One configuration per environment**: `TENSHI_ENV=local|dev|staging|prod` (or any lower case name) loads `tenshi-config.<environment>.json`; `TENSHI_CONFIG` still wins and, without `TENSHI_ENV`, nothing changes. The files of the environments are committed (they hold no secrets) and `tenshi-config.local.json` is ignored.
- **`npm run tenshi config check -- --env=staging`** for CI/CD: shape of the file, unknown keys, modules that need another module, the production start guard, and the secrets that are missing from the environment. It prints names, never values, and exits with 1 when something fails (`--strict` also on warnings, `--json`). `npm run config:check:prod` runs it from the build.
- **The installer asks for a shortcut first**: Basic, SaaS, SaaS with AI, or choose one by one (`--preset`). It writes a **small** `tenshi-config.json` (the core and what you chose; every other section uses the defaults of the framework), the OpenAPI document is open in development and only for who holds `openapi.read` in production, and it creates the files of the environments you pick (`--environments`). Multi-tenant stays optional in every shortcut.
- **`npm run test:modules`** runs only the tests of the core and of the modules your configuration turns on.
- **`npm run tenshi map`** writes `.tenshi/map.md` and `.tenshi/map.json`: for each module its main files, routes with who may call them, events, tables and tests, so an LLM reads one file instead of the code. A test fails when the map is old.
- **Community files**: `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1, reports through the private reports of GitHub), the Developer Certificate of Origin in `CONTRIBUTING.md` (`git commit -s`, no CLA) with a check in the CI, and deployment with **Docker** or with **PM2** side by side in [docs/en/DEPLOYMENT.md](docs/en/DEPLOYMENT.md).
- Hot reload of the configuration, `.env` support next to the configuration file, new `TENSHI_*` environment variables (`TENSHI_REDIS_URL`, `TENSHI_UPLOADS_SIGNING_SECRET`, `TENSHI_MCP_ENCRYPTION_KEY`, `TENSHI_INSTANCES`, `TENSHI_CLUSTER_MODE`).

### Changed

- **Secrets: two ways.** `.env` or `TENSHI_*` variables (recommended), or the environment's configuration file (then add it to `.gitignore`). An empty line in `.env` no longer hides the value of the configuration file; `config check` warns about each secret written in a configuration file.
- **Framework and application are separated**: the framework and the built-in modules live in `tenshi/` (`tenshi/builtin/<module>`), the application in `src/`. The framework never imports from `src/`. Imports use aliases (`@TenshiJS/*`, `@index/*`, `@modules/*`, `@entity/*`).
- Every feature is a **module** declared with `defineModule`, switched with `MODULES.<name>` instead of the old `*.ENABLED` flags.
- `Idempotency-Key` is required when creating payments and refunds.
- A provider timeout in payments answers `200` with `status: "unknown"` instead of `502`.
- `POST /ai/agents/run` is replaced by `POST /ai/runs`; the RAG routes moved to the `rag` module (`/rag/documents`, `/rag/ask`, `/rag/search`).
- Models receive tool results fenced as untrusted data; a RAG answer without a citation says it could not be confirmed.
- Rule errors answer through one helper (`answerRuleError`) with one base class (`RuleError`); HTTP statuses and texts did not change.
- **Express 5** (`body-parser` 2), **Node.js 22.13 or newer**, TypeScript 6 and Jest 30. The public routes did not change; routes of an app with a wildcard or an optional parameter are written the Express 5 way (see [docs/en/UPGRADING.md](docs/en/UPGRADING.md), section 13).
- The auth, oauth, document, email and user controllers are thin: their rules live in services (`AuthService`, `OAuthLoginService`, `DocumentService`, `UserEmailService`, `UserService`) and their errors are rule errors with a table each.
- `tenshi-config.prod.json` and the other files of an environment are no longer in `.gitignore` (they hold no secrets: write them in `.env` or in `TENSHI_*` variables); only `tenshi-config.local.json` is ignored. A project that keeps secrets in its `tenshi-config.prod.json` moves them out first (`npm run tenshi config check` warns about each one).
- A small configuration file is enough: `COMPANY`, `SERVER`, `SUPER_ADMIN`, `DB`, `JWT`, `URL_FILES`, `LOG` and the public routes of `HTTP_REQUEST` have defaults too (debugging off, no secrets).
- The implicit ETag of Express is off: use `CACHE.HTTP.RULES` or `httpCache()`.
- `Tenshi.postman_collection.json`, `openapi.json` and `client/tenshi-client.ts` are generated files.
- The Docker image runs the cluster (`node scripts/cluster.js runtime`) and is built with `ARG WITH_PM2`.
- `SERVER.MAX_REQUEST_PER_SECOND` became `SERVER.RATE_LIMIT`; `SUPER_ADMIN.ROLE_CODE` became `SERVER.SUPER_ADMIN_ROLE`.

### Removed

- `roles.json` (roles come from the database), `PLANS.CATALOG` and `PLANS.DEFAULT_PLAN` (imported once, then ignored), `AI.RAG.HYBRID`, `AI.CHAT.SYSTEM_PROMPT` (now the prompt `ai.chat`).
- `POST /ai/agents/run`, `POST /ai/rag/ingest`, `POST /ai/rag/ask`.
- `pm2` as a dependency (it is AGPL-3.0; install it globally if you want it).
- The per-module `answer<X>Error` helpers, `RunTrace`, `RoleRepository` and other dead code listed in [docs/en/UPGRADING.md](docs/en/UPGRADING.md#12-breaking-changes-in-the-typescript-api).

### Security

- `SECURITY.md`: reports only through the private vulnerability reports of GitHub (no email); goals of 30 days to acknowledge, 60 to assess and 120 to fix; the protections of OAuth, the credit ledger, the integrity hash of the prompts and the security audit that cannot be turned off are listed.
- `npm run tenshi config check` finds a secret written in a committed file and reports the variable that should hold it, without printing the value.
- The production startup guard refuses to start with empty, short, development or repeated secrets, with debugging or `synchronize` on, or with test or fake providers.
- Tenant filter fails closed; roles cannot be escalated by editing users; the first start seeds roles from code, not from a file.
- Webhooks: signed deliveries (`Tenshi-Signature`, HMAC-SHA256 with a timestamp), SSRF guard on destination URLs, encrypted secrets.
- MCP credentials and two-factor secrets are encrypted at rest (key from the environment); credentials only travel over `https` in production.
- Idempotency keys for payments and refunds; unknown provider state is reconciled, never guessed.
- Guardrails against prompt injection and unsafe output in the AI layer; evals to keep them honest.
- Audit log masks secrets; `GET /privacy/export` and account deletion.
- Signed, short-lived URLs for files; uploads are checked by owner and organization.
- Local embedding model files are downloaded from a pinned commit and verified by SHA-256.
- A SQL injection guard test fails the build when SQL is built by pasting values.

## [1.1.0] - 2025-06-26

The security and clean-clone release. Builds and runs from a clean clone with one `package.json`; no secrets in the repository (production uses `tenshi-config.prod.json` or `TENSHI_*` variables and refuses development secrets); security fixes (exact public routes, one shared rate limiter, CORS whitelist, expiring single-use links, no tokens or hashes in logs, uniform answers against user enumeration); scoped updates and deletes; social login with Google, GitHub and LinkedIn; two-factor authentication; transactions, events, audit and privacy; queue, webhooks, feature flags, preferences, plans and payments; unit, integration and end-to-end tests with a GitHub Actions workflow.

## [1.0.0] and earlier

Earlier releases: see the git history (the first commit is from July 2024).
