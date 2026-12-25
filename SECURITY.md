# Security policy

Thank you for helping to keep Tenshi and the projects built on it safe. How Tenshi protects an app, told as ten attacks, is in the [security guide](docs/en/SECURITY.md).

## Reporting a vulnerability

**Please do not open a public issue for a security problem, and do not send it by email.** The only channel is the private vulnerability reporting of GitHub:

1. Open the repository on GitHub: <https://github.com/fabian7593/Tenshi-Backend>.
2. Go to the **Security** tab and choose **Report a vulnerability** (GitHub private vulnerability reporting / security advisories).
3. Describe the problem. Helpful details: the version or commit, the route or module, the configuration involved, the steps to reproduce (a small `curl` or a failing test is ideal), the impact you see, and a suggested fix if you have one.

Only the maintainers of the repository and the people you add to the report can read it. Never include real secrets, real user data or production URLs in a report.

## Supported versions

| Version | Supported |
|---------|-----------|
| 2.x | yes: security fixes |
| 1.x | no. Upgrade with [docs/en/UPGRADING.md](docs/en/UPGRADING.md) |

## What to expect

Tenshi is maintained by volunteers, so these are goals, not guarantees:

| Step | Goal |
|------|------|
| Acknowledge your report | within 30 days |
| Assess it (accepted, needs more information, or not a vulnerability) | within 60 days |
| Fix or mitigation for a confirmed problem | within 120 days |
| Public advisory and a note in [CHANGELOG.md](CHANGELOG.md) | when a fixed version is released |

We credit the reporter in the advisory unless you prefer to stay anonymous. Please give us reasonable time to fix the problem before you publish details (coordinated disclosure).

## What Tenshi protects (scope)

A problem that breaks one of these protections is in scope. Each line links to the guide that explains it, and the code that implements it.

| Area | Protection | Guide |
|------|------------|-------|
| Authentication | Passwords hashed with bcrypt and checked by a configurable policy (length, character kinds, not the name or email, and a list of forbidden passwords the project provides); short access tokens and refresh tokens; account lock after failed logins; expiring single-use activation and reset links; uniform answers against user enumeration | [Authentication](docs/en/modules/auth.md) |
| Sessions | Logout and revocation are shared by every process (`JWT.REVOCATION_STORE`); each session can be listed and closed; a password reset ends every session | [Authentication](docs/en/modules/auth.md) |
| Two-factor | TOTP secret encrypted with AES-256-GCM; recovery codes; rate limit | [Two-factor](docs/en/modules/two-factor.md) |
| Roles | Roles and permissions in the database; **anti-escalation**: you cannot give a role whose permissions you do not hold; a role cannot lose the permissions of `client` | [Roles and permissions](docs/en/modules/roles-and-permissions.md) |
| Social login (OAuth) | A single-use, expiring `state` ticket tied to its provider (against CSRF); PKCE with `S256`; the `id_token` is checked for signature, issuer, audience, expiry and nonce; in production every address of the flow must be `https` and a provider needs its client secret | [Authentication](docs/en/modules/auth.md) |
| Tenant isolation | The repository filters every query by organization and **fails closed** (`TENANT_REQUIRED`) when it cannot know the tenant | [Multi-tenant](docs/en/modules/multi-tenant.md), [ADR 0018](docs/en/adr/0018-tenant-filter-fails-closed.md) |
| Credits | The ledger of credits is **insert only** (rows are never edited): what happened is always in the ledger, and a unique key per operation stops a charge or a grant from happening twice | [Credits](docs/en/modules/credits.md) |
| Idempotency and payments | Mandatory `Idempotency-Key` on payments and refunds; unknown provider state is reconciled, never guessed; the provider webhook is verified | [Payments](docs/en/modules/payments.md), [ADR 0005](docs/en/adr/0005-mandatory-idempotency-key.md) |
| Webhooks (outgoing) | Signed deliveries (`Tenshi-Signature`: HMAC-SHA256 over a timestamp and the raw body, 5 minute tolerance); endpoint secrets encrypted; **SSRF guard** on destination URLs (private, loopback and link-local addresses refused, checked again at connect time) | [Webhooks](docs/en/modules/webhooks.md) |
| MCP | Server and client credentials encrypted (AES-256-GCM, key from the environment), decrypted only in memory at call time, sent only over `https` in production; same SSRF guard; no redirects followed; tools are declared routes, so they use the same permissions | [MCP](docs/en/modules/mcp.md), [ADR 0014](docs/en/adr/0014-mcp-tools-are-declared-routes.md) |
| Prompts | Every version of a prompt has a SHA-256 **hash** of its content (template, model, temperature, schema): a row edited directly in the database no longer matches its hash, so the registry refuses it and writes the security event `ai_prompt.integrity_failed` instead of sending a poisoned prompt | [Prompts and evals](docs/en/modules/prompts-and-evals.md) |
| AI | Guardrails for the OWASP LLM Top 10: prompt-injection patterns, tool results fenced as untrusted data, sensitive-data and output filters, tool permissions, token and call limits, required citations in RAG | [Guardrails](docs/en/modules/guardrails.md) |
| SQL | Every value is a parameter; a test reads the source and fails when SQL is built by pasting values (`test/unit/SqlInjectionGuard.test.ts`) | [Testing](docs/en/TESTING.md#the-convention-tests) |
| HTTP | Rate limits (global and per area), Helmet security headers, CORS allow-list, `x-powered-by` removed, request validation | [Request lifecycle](docs/en/core/request-lifecycle.md), [Configuration](docs/en/CONFIGURATION.md) |
| Files | Uploads checked by owner and organization (404 instead of 403 so existence is not revealed); signed URLs are short-lived and tamper-evident | [Uploads](docs/en/modules/uploads.md) |
| Audit and privacy | Passwords, tokens and 2FA data masked before they reach the audit log; **the security audit cannot be turned off**: logins, failed logins, role and permission changes, 2FA and similar events are written even with `AUDIT.ENABLED` off, and kept for `AUDIT.SECURITY_RETENTION_DAYS`; data export and account deletion | [Audit and logs](docs/en/modules/audit-and-logs.md), [Privacy](docs/en/modules/privacy.md) |
| Startup | In production the server refuses to start with empty, short, repeated or development secrets, debugging on, `synchronize` on, or fake and test providers | [Configuration](docs/en/CONFIGURATION.md#production-startup-guard), [Deployment](docs/en/DEPLOYMENT.md) |
| Supply chain | Lockfile with integrity hashes; CI runs `npm audit --omit=dev --audit-level=high`; optional heavy dependencies; the local embedding model is verified by SHA-256 | [ADR 0020](docs/en/adr/0020-optional-dependencies.md) |

## Out of scope

These are not vulnerabilities of Tenshi itself (although we are happy to improve the documentation about them):

- Problems that need a configuration the startup guard already refuses in production, or a development build (`NODE_ENV` not `production`, `SERVER.IS_DEBUGGING` on).
- The values of `tenshi-config.json` marked `dev-only`: they are public on purpose and only for local development.
- Secrets that an operator committed, logged or shared themselves.
- Vulnerabilities in a dependency with no way to reach them through Tenshi (report them to that project; if Tenshi is affected, tell us).
- Denial of service by raw volume of traffic (use a firewall, a CDN or a load balancer), and missing HTTPS (Tenshi expects a reverse proxy to terminate TLS).
- The accuracy of a model's answer. Tenshi limits what an AI can do and cites its sources, but it cannot make a model always right.
- Vulnerabilities in the code of an application built on Tenshi (`src/`), unless they come from a flaw in the framework.
- Social engineering, physical access, and automated scanner reports without a working proof.

## Known `npm audit` alerts

`npm audit --omit=dev` (what ships to production, and what the CI runs) reports **0** vulnerabilities. The full `npm audit` (with the development tools) reports the following one, for which there is no fixed version yet (checked on 2026-12-08, after `npm audit fix`):

| Advisory | Package | Why it does not apply to Tenshi |
|---|---|---|
| GHSA-c6wh-w8c3-cv3g (moderate): an absolute `ignore` pattern of `glob` is bypassed when the `cwd` or `root` path contains braces. It also shows as the packages that depend on it: `rimraf` and `ts-node-dev`. | `glob` (`<= 14.0.5`), through `rimraf`, through `ts-node-dev` | `ts-node-dev` is a development dependency used only by `npm run dev` (it restarts the server when a file changes). It is not in the build, the Docker image, nor `npm ci --omit=dev`. Tenshi passes no user input to it, and the pattern bypass needs a project path with braces. Production runs `node build/src/server.js`. The test runner already uses a fixed `glob` (14.0.7) through an override. It will be updated when `ts-node-dev` or `rimraf` publishes a version that depends on the fixed `glob`. |

The advisory of `minimatch` (GHSA-3924-r96c-gp9w, a cache-key weighting bypass) had a compatible fix and was applied with `npm audit fix` (only `package-lock.json` changed).

## Hardening checklist for operators

Run through this before you go live. The [deployment guide](docs/en/DEPLOYMENT.md) has the details.

- [ ] Keep the secrets in `.env` or in `TENSHI_*` environment variables (recommended). If you keep them in an environment's configuration file instead, add that file to `.gitignore`: a secret must never be committed; every secret random, at least 32 characters and different in each environment. Run `npm run tenshi config check -- --env=prod` in your pipeline: it exits with a failure when something is missing and prints names, never values.
- [ ] Keep `SERVER.IS_DEBUGGING` and `DB.SYNCHRONIZE` off; let the startup guard run (do not bypass it).
- [ ] Serve only over HTTPS behind a reverse proxy; set `SERVER.TRUST_PROXY` to the exact number of proxies; set `SERVER.CORS.ALLOWED_ORIGINS` to your own front ends.
- [ ] Back up the encryption keys (two-factor, webhooks, MCP) separately from the database; losing one makes its data unrecoverable.
- [ ] Use a database user with only the privileges the app needs; keep the database off the public internet.
- [ ] In a cluster: rate limit store `database`, cache `redis`, token revocation store `database`.
- [ ] Do not expose `/openapi.json` and `/docs` in production unless you protect them (`OPENAPI.PRODUCTION = "protected"`).
- [ ] Keep `WEBHOOKS.BLOCK_PRIVATE_NETWORKS` and `MCP.CLIENT.BLOCK_PRIVATE_NETWORKS` on `auto` or `true`.
- [ ] Turn off the modules you do not use (`MODULES.<name>`), and the payment, AI and email providers you do not need.
- [ ] Take real provider keys (live mode) only in production; use test keys elsewhere.
- [ ] Run `npm audit --omit=dev` and update dependencies regularly; read the [CHANGELOG](CHANGELOG.md) before each update.
- [ ] Ship logs somewhere safe, watch the audit log for security events, and rotate any secret that may have leaked.
