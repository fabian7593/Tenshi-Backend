# Changelog

All notable changes to Tenshi are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

How to move a project from 1.x to 2.0: [docs/en/UPGRADING.md](docs/en/UPGRADING.md). Configuration keys: [docs/en/CONFIGURATION.md](docs/en/CONFIGURATION.md).

## [2.1.0] - 2026-11-30

Tenshi 2.1 adds what a web front end needs from the backend. It is a minor version: a 2.0 client keeps working with the default settings. How to move from 2.0: [docs/en/UPGRADING.md](docs/en/UPGRADING.md), section 16.

### Added

- **`tenancy:to-multi` with two strategies, to choose** (`--strategy=shared|per-user`; without it a terminal asks and a script stops naming both): `shared` is the move of before (one organization for everybody, for an internal app); `per-user` gives every account that is not the super admin and not yet in an organization an organization of its own (named after the account, the account is its owner), moves its billing records there and puts its rows in it. Rows are assigned by a new optional declaration in `defineModule`, `tenantEntities: [{ entity, ownedBy: { userColumn } }]` (or `{ parent, column }` to follow a parent, `billingColumn`, `onlyWhen`), already written for `ai`, `rag`, `embeddings`, `uploads` and by `npm run tenshi generate`. A table with rows without organization and no declared owner stops the move before anything changes; rows whose account is missing, deleted or the super admin stay as they are and are listed. One transaction, the usual backup, on sets of rows (the billing move now takes owners in chunks of 500), one audit row, safe to run again. `npm run tenancy:status` shows what each strategy would do. Docs: *Which one do I pick?* in [PRODUCT-SHAPES](docs/en/PRODUCT-SHAPES.md) and section 3.4 of [multi-tenant](docs/en/modules/multi-tenant.md).
- **Name and email in the member list, who invited in the invitations, and search in the server.** `GET /organization_member/get_all` and `get` add `first_name`, `last_name` and `email` to each row (from `users`, one join per page; `null` for a deleted account), and the answers of `add`, `edit`, `delete` and `transfer_ownership` carry them. The list takes `q` (first name, last name, email) and the new orders `sort=name` (first name, then last name) and `sort=email`, next to `page` and `size`; without `status` it shows only the `active` and `suspended` members (total and pages count only them), and `?status=removed` lists the removed ones. `GET /organization_invitation/get_all`, `get` and `delete` add `invited_by_name` (`null` when nobody invited or the account is gone). The status filter of the invitations is the status the answer shows: `?status=pending` leaves out the invitations whose date passed and `?status=expired` lists them (an adapter can do this for any worked-out value with `adjustListQuery`). For this, `defineListSpec` accepts `joins`, `alias.column` names and `sortBy` in the lists that run their own query. Docs: [en](docs/en/modules/multi-tenant.md), [es](docs/es/modules/multi-tenant.md), section 3.3.
- **Refresh token rotation** (`JWT.REFRESH_TOKEN.ROTATE`, **on by default**; apps of 1.x that do not save the new token turn it off while they are updated): `POST /auth/refresh_token` answers a new refresh token and the old one stops working; using an old one again closes the whole session (security event `session.revoked`). Only the SHA-256 of the token is stored. `JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS` (default 10, `0` = strict) lets two refreshes of the same token at the same moment end on the same successor, kept encrypted.
- **`GET /me/context`**: the user, role, organization, permissions, `ui` keys, modules that are on, tenancy mode and preferences in one answer.
- **Scope of the permissions** (`platform` or `organization`, declared in `defineModule`, shown by `GET /permissions`) and, in multi-tenant mode, **the admin as the administrator of one organization** (level 60, organization permissions only, assignable by the owner). New `POST /organization_member/:id/transfer_ownership` (the previous owner gets `previous_owner_role`, or the admin role when the organization can give it, else the member role) and permission `organization.transfer`.
- **The convention of the lists**: `sort`, `order`, `q` and simple filters on every `get_all` of the core, with the allowed values declared per entity (`defineListSpec`, `setListQuery`) and shown in the OpenAPI document; the generator writes them for new entities.
- **Several API keys** (`SERVER.API_KEYS`, only the SHA-256 stored) and `npm run tenshi apikey create | list | revoke`; the logs and the audit keep the id of the key (`api_key_id`).
- **Examples** of the request and of the answer of every operation of the OpenAPI document (a test fails without them).
- **Rules for the password and the email** (`EMAIL_REGEX` and the password policy below): the password takes any symbol (8 to 128 characters, Unicode aware); the email follows a practical rule (254 characters, 64 before the `@`, no dots at the edges or doubled, labels of up to 63 characters). The entries of `regex.json` may have `flags`, `minLength` and `maxLength`, which the OpenAPI document shows as `pattern`, `minLength`, `maxLength` and `x-pattern-flags` on the email and password fields of register, create and edit user, reset password and invitations. The email of a body is trimmed and its domain lowered in one helper (`tenshi/helpers/CredentialRules.ts`). `npm run setup`, `config check` and the production guard validate `SUPER_ADMIN.USER_EMAIL` and `SUPER_ADMIN.PASSWORD`.
- **Configurable password policy** (`AUTH.PASSWORD_POLICY`: `MIN_LENGTH`, `MAX_LENGTH`, `REQUIRE_LOWERCASE`, `REQUIRE_UPPERCASE`, `REQUIRE_DIGIT`, `REQUIRE_SYMBOL`, `BLOCK_PERSONAL_INFO`, `BLOCKLIST_FILE`), checked by named rules (`too_short`, `too_long`, `missing_lowercase`, `missing_uppercase`, `missing_digit`, `missing_symbol`, `contains_personal_info`, `common_password`, `custom_rule`) in register, reset password and create or edit user; a refused password answers `400` with `data: { field: "password", rules: [...] }`. New public `GET /auth/password-policy` (the rules, never the list). Tenshi ships no list of passwords: a file (`BLOCKLIST_FILE`, compared in lower case and without the digits and symbols at the end) or a `PasswordBlocklist` the project registers (`tenshi/security/PasswordBlocklist.ts`; the core never calls the network). The OpenAPI `pattern` of a password field comes from the policy.

- **Your own account**: `GET` and `PUT /me/profile` (name, phone, language, picture; the email, the role and the status are never read) and `POST /me/password` (needs the current password, follows the password policy, ends the other sessions and keeps this one; a wrong current password answers 400 and counts for the lock of the account). Events `user.profile_updated` and `user.password_changed` with `via: "change"`; an email tells the owner that the password changed. `PUT /user/edit` is still the administration route (`user.update`).
- **Local mailbox for development** (`EMAIL.PROVIDER: "outbox"`, `EMAIL.OUTBOX_DIR`): each email is saved as `.html` and `.eml` (nothing is sent, nothing of the body goes to the log); the production startup guard refuses it. Mailpit is documented as the external option.
- **A clear login without enumeration**: a wrong password and an unknown account answer the same 401; with the right password the login says `data.reason` `account_not_confirmed` (403), `account_suspended` (403) or `account_locked` (401, `Retry-After`). `POST /auth/resend_confirmation` (always the same 200, limited per email and per IP), `AUTH.REQUIRE_EMAIL_CONFIRMATION` and `AUTH.REGISTRATION_ENABLED`.
- **`data.reason` in rule errors** (`{ status, key, reason }` in a `RuleTable`): `current_password_wrong` and `same_as_current` in `POST /me/password`, and the reasons of every new rule below.
- **Policy of sessions** (`AUTH.SESSIONS.MAX_PER_USER`, `ON_LIMIT` `close_oldest` or `refuse_new` with 409 `too_many_sessions`); the sessions it closes end with the reason `session_limit` and a security event; `GET /me/context` has `sessions`.
- **Change of email**: `POST /me/email` (current password, new address that is valid, different and free) and the public link `GET /me/email/confirm/:token` (single use, only the SHA-256 stored, `AUTH.EMAIL_CHANGE_TTL_MINUTES`); the old address is told, every session ends, security events `user.email_change_requested` and `user.email_changed`; `GET /me/profile` shows `pending_email`. Migration `PendingEmail`.
- **News emails and delivery**: `users.email_status` (`ok`, `unsubscribed`, `bounced`, `complained`; migration `EmailStatus`), two categories of email (`transactional`, `news`) checked before every send and counted (`EmailService.metrics()`), one-click unsubscribe (signed link, `List-Unsubscribe` and `List-Unsubscribe-Post`, RFC 8058; `GET`/`POST /email/unsubscribe/:token`, `POST /email/resubscribe/:token`), the switch `news_emails` in `/me/profile`, and the webhooks of the provider (`POST /email/webhooks/:provider`; Resend with the Svix signature, `IEmailWebhookProvider` for another one). No scheduler of campaigns.
- **`GET /app/capabilities`**: what the backend offers before the sign-in (registration, confirmation, password recovery, 2FA, social login providers, tenancy, sessions, news emails, languages), public and kept for 5 seconds.
- **Notifications for the front end (2.1g)**: the types come from `NOTIFICATIONS.TYPES` (`type` is a `varchar(40)`, not an enum; `APPOINTMENT*` are gone from the defaults), the `code` cannot change after creating (`data.reason: "code_immutable"`), the notifications of the system (`is_system`) cannot be deleted (`system_notification`), `POST /notification/send_test` sends one to the caller (with a limit), `GET /usernotification/mine`, `unread_count`, `mark_read` and `read_all` for the bell (only the caller's), and `notifications { types, email_templates, languages }` in `GET /app/capabilities`. The OpenAPI document carries a `description` and a real `example` per field (`static apiDocs` of an entity), the edit body has no `code`, and the rows of `GET /document/get_all` are typed. Migration `NotificationTypesAndSystem`.
- **Booleans match the contract (2.1h)**: the TINYINT columns that an entity declares `boolean` answered `0` / `1` while `openapi.json` said `boolean` (`Notification.required_send_email` broke a front end list). A shared transformer (`tenshi/entity/booleanTinyint.ts`) applied to every such column of the framework (and to the entities `npm run tenshi generate` writes) now answers `true` / `false`; a project that compared with `0` / `1` must change it (UPGRADING section 16). New test `ContractResponses.e2e` checks real answers against `openapi.json`.
- **`WELCOME` notification seeded (2.1h)**: migration `SeedWelcomeNotification` creates it (`is_system = 1`, no email) when missing, so the welcome subscriber works in every database without a manual step.
- **Emails with the design of your brand, for every flow**: one base layout (dark header, light card, button with an automatic text color by WCAG contrast, the link in plain text, a footer with the reason; tables, inline CSS, 600 px, a plain-text part and a dark mode) and a catalog of 20 emails in en and es: account (confirm, resend, welcome, created by an admin), password, change of email, security (2FA on and off, recovery codes, account locked, new device), privacy (account deleted, data export ready), organization invitation and news. `EMAIL.BRAND`, `EMAIL.LINKS`, `EMAIL.WELCOME_EMAIL` and `EMAIL.NEW_DEVICE_ALERT`; `config check` validates colors, contrast and links. `renderEmail`, `sendTemplatedEmail` and `registerEmailDefinition` for your own emails.
- **The buttons lead to the front end** (`COMPANY.FRONT_END_HOST` plus the paths of `EMAIL.LINKS`; `MODE: "backend"` keeps the routes of the server). `GET /confirmation_register/:token`, `/active_user/:token` and `/verify_forgot_password/:token` answer JSON with `Accept: application/json`.
- **`DELETE /me/email`** cancels the pending change of email.
- **`npm run tenshi email preview`** writes every email, in every language, light and dark, with an `index.html`; it needs no database and no network.

- **What the front end needs from organizations and billing (2.1i).**
  - **Organizations:** `POST /organization_invitation/:id/resend` (new token, `TENANCY.INVITATION_MAX_RESENDS`), `send_email` on create, the invitation email is now sent; close an organization on the last paid day (`GET /organization/close_preview`, `DELETE /organization/delete`, `POST /organization/close_undo`, job `tenshi:organization-closings`, nothing is deleted, notices to the members); `members_count`, `plan_code`, `plan_name`, `subscription_status` and `credit_balance` in `GET /organization/get_all`, `active_subscribers` and `trial_subscribers` in the plans.
  - **Billing:** `POST /me/subscription/resume`; `GET /me/subscription/change/quote` (the same code as the change); `trial_ends_at`, `past_due_since`, `next_retry_at`, `grace_ends_at` and `renewal_attempts` in the subscription; **retries of a failed charge** (`PLANS.RETRY_DAYS`) and notices for the trial that ends (`PLANS.TRIAL_NOTICE_DAYS`) and the charge that failed; the job `tenshi:subscriptions` now runs every **60 minutes** by default and the pace is a live setting (`PLANS.MAINTENANCE_INTERVAL_MINUTES`).
  - **Contract and texts:** typed answers for organizations, members, invitations, `/me/organizations`, `/me/context`, `/permissions` and the whole billing (`namedSchema`); a name and description in English and Spanish for each permission (`texts`); `data.reason` on the refusals of organizations; `system notices` for the modules (`noticeUsers`).
  - New events `organization.closing_scheduled`, `organization.closing_canceled`, `organization.invitation_resent`, `subscription.resumed`, `subscription.renewal_failed`, `subscription.trial_ending`. Migrations `InvitationResend`, `OrganizationClosing`, `SubscriptionRetries`.

- **What a SaaS needs from the backend (2.1j).**
  - **One account, many companies:** creating a company is checked against the platform role, `TENANCY.USERS_CAN_CREATE_ORGANIZATIONS` and `TENANCY.MAX_OWNED_ORGANIZATIONS` (race-safe), `POST /me/organization/leave`, `can_create_organization` in `GET /me/context`, and **one free trial per owner account** (`PLANS.TRIAL_PER_OWNER_ACCOUNT`, migration `TrialOwnerAccount`).
  - **Shapes of SaaS:** `saas { shape, signup_creates_organization, users_can_create_organizations, max_owned_organizations, seats, org_custom_roles, org_branding, sub_accounts }` in `GET /app/capabilities`; `tenshi init` asks the shape (`--shape`, `--custom-roles`).
  - **Roles per company** (`TENANCY.ORG_CUSTOM_ROLES`, off by default; migration `OrganizationRoles`): a copy of a template (`org_editable`) edited per company, roles of its own at levels 11 to 59, `/organization_role` routes, the permission `organization.role_manage` (the owner always has it and can give it to the admin, who then edits only roles below 60), a person sees only the roles below its level and its own (the ones above answer `404`, the hierarchy stays private), a per-company cache with its own stamp, audit events, and tests of escalation and concurrent edits.
  - **Seats** (`TENANCY.SEATS`): the plan limit `members` counts active members plus pending invitations; invite, add, accept and bring back answer `402` with `data.reason` `seats_limit` (two invitations at once with one free seat leave one).
  - **The invitations waiting for an account:** `GET /me/invitations` lists the pending invitations to the email of the account (company, role, who invited, expiry) and `POST /me/invitations/:id/accept` joins without the token. Only for an account whose email is proven (`verified_at`: the confirmation link, a social login or a change of email); otherwise the list is empty and the accept answers `404`. The link of the invitation email now goes to `/accept-invitation/{token}` (`EMAIL.LINKS.ACCEPT_INVITATION`).
  - **More in `GET /me/context`:** `organization.closes_at` (when the closing of the company is scheduled, for every member), `create_organization_denied` (`organization_limit` or `creation_not_allowed`, the same codes as `POST /organization/add`) and `pending_invitations` (how many invitations wait for the account, to reach them from any page).
  - **Stable error codes in every answer:** `data.reason` and `data.errors[{ field, code, params? }]` from one helper (`tenshi/errors/FieldErrors.ts`); database errors never show the engine's code.
  - **Two decisions recorded:** [ADR 0021](docs/en/adr/0021-roles-per-company.md) (roles per company) and [ADR 0022](docs/en/adr/0022-english-api-with-stable-codes.md) (the API speaks English, with stable codes).

- **Login providers as a registry**: `registerOAuthProvider()` (`tenshi/oauth`) adds a provider at startup without touching the core; Google, GitHub and LinkedIn are registered the same way. Reserved names (the segments of `/auth/oauth`) and clear errors for an invalid or repeated name. `OAUTH.PROVIDERS.<NAME>` and `TENSHI_OAUTH_<NAME>_*` work for every registered provider. Removed the dead `USERINFO_URL` and `IOAuthProvider.usesOpenIdConnect`. See [ADR 0023](docs/en/adr/0023-oauth-providers-as-a-registry.md).
- **`POST /auth/oauth/link/confirm`**: linking a provider is confirmed by the session that asked for it. `?client_state=` at `start` and `client_state` at `exchange` tie a login to the client that began it (both required: `start` without it answers `400 invalid_client_state`, `exchange` without it or with another value answers `401 invalid_code`; Tenshi Frontend always sends it). One account per provider (unique index `(user_id, provider)`, migration `OAuthIdentityUserProvider` that stops and lists duplicates, never deletes). The email `oauthLinkedEmail` (en/es) tells the owner when a provider is linked to an existing account. Stable `data.reason` codes for the errors of the flow.

- **Guide "Choose the shape of your product"** ([en](docs/en/PRODUCT-SHAPES.md), [es](docs/es/PRODUCT-SHAPES.md)): a plain SaaS (`single`) against a SaaS with companies (`multi`) and its shapes (`personal`, `team`, `team-solo`, `agency` reserved), the `TENANCY` switches one by one, how to choose at `npm run tenshi init`, how to change later (`tenancy:status`, `tenancy:to-multi`, `tenancy:to-single`) and what Tenshi Frontend shows in each shape.
- **`queryRequired` in `describe()`**: a route says which of its query parameters are required (`openapi.json` marks them `required: true`); `GET /auth/oauth/:provider/start` uses it for `client_state`.

### Changed

- `npm run tenshi init` with `--tenancy=multi` (or a shape with companies) turns on the module `organizations` and what it needs, and says so, whatever the shortcut; if the project has no such module it stops with a clear message.
- `tenancy:to-multi` moves the billing records of each user (current subscription with its changes and periods, usage counters, free trial, redeemed coupons, credit wallet with its ledger) to the organization the user owns, and `tenancy:to-single` moves them back to the owner of the organization, in the same transaction, idempotent, deleting nothing. A case with no clear answer (a user who owns no or several organizations, an organization with no or several owners, two current subscriptions, wallets or trials, the same usage counter) is left as it is and listed in the summary. The backup of both commands now covers the billing tables.
- The command `tenancy:admin-role` is removed: `tenancy:to-multi` and `tenancy:to-single` already give the admin role the shape of the mode.
- A session with no refresh token hash is not valid: its refresh answers `401` and closes it (nothing is deleted; the person logs in again).
- The `admin` role in multi-tenant mode (see above); `organization.close` belongs only to the owner. `tenancy:to-multi` and `tenancy:to-single` adjust the admin role (`to-single` now asks for `migrate to single` and writes a backup).
- `AuthService.refresh` answers `{ accessToken, refreshToken }`; the refresh tokens carry a random `jti`; the file `tenshi init` writes has `ROTATE` on.
- A `sort`, `order`, `q` or filter value a list does not allow is ignored (as in 2.0) and named in a `Warning: 299` header; it never reaches the query. The lists of roles, plans and coupons include the `pagination` block.
- `config check` warns when `JWT.REFRESH_TOKEN.ROTATE` is off, and (with `--production`) when `AUTH.LEGACY_GET_REFRESH` is on; it validates `SERVER.API_KEYS`. In production one enabled key of `SERVER.API_KEYS` replaces `SERVER.SECRET_API_KEY`.

- **The login no longer validates the complexity of the password** (only that it is not empty and has at most 128 characters; a longer one answers like a wrong password): an account made under an older rule keeps entering and the error does not reveal the rule.
- A failed regex validation answers the text of the rule (it answered `Message Missed : ...`). The seed of the super administrator skips an email or password that the rules refuse (`npm run setup` stops first and says what is missing).
- `PASSWORD_REQUIRED_REGEX` is no longer in the `regex.json` of the framework (the password has its own policy). A `PASSWORD_REQUIRED_REGEX` that a project changed in its own `regex.json` still applies, as the rule `custom_rule`, and `config check` says to move it to `AUTH.PASSWORD_POLICY`. The login limit of 128 characters is now `AUTH.PASSWORD_POLICY.MAX_LENGTH`.

- The emails of Tenshi no longer come from HTML files: `registerEmail.html`, `registerExistingEmail.html`, `forgotPasswordEmail.html`, `recoverUserByEmail.html`, `passwordChangedEmail.html`, the three `emailChange...` files and `genericTemplateEmail.html` are removed (`activeAccountPage.html` stays) and the old keys of `emailMessages.<language>.json` with them. A template of your own in `Notification.email_template` still works. UPGRADING, section 16.

- **`info` and `message` are English only (2.1j).** The Spanish translation of the answers (`messages.es.json`, `Accept-Language`) is removed: the text is for developers, the codes (`data.reason`, `data.errors`) are the contract. The permission `texts { en, es }` and the invitation email keep following `Accept-Language`. The rule errors of the roles now carry `data.reason`. See [UPGRADING](docs/en/UPGRADING.md), section 16.

### Deprecated

- `GET /refresh_token/{refreshToken}` (the route of 1.x, the token travels in the URL): `AUTH.LEGACY_GET_REFRESH` is **off by default** and answers `404`; turn it on while your apps of 1.x are updated (it then answers `Deprecation` and `Link` headers). Removed in 3.0.

### Security

- **Link CSRF closed.** The callback of a provider link used to link at once, so a link sent to another person attached the provider account of that person to the account of the sender. Now it gives a one-time code and only the session that started the link can confirm it. A login can also be tied to the browser that began it, and the owner of an account is told by email when a provider is linked to it.
- A stolen refresh token stops working after one use, and its reuse closes the session. A key of a mobile app can be revoked without touching the web. The admin of an organization never reaches another organization or the routes of the platform, and cannot touch the owner.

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
