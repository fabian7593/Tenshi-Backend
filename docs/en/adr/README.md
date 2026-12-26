# Architecture Decision Records (ADRs)

An ADR is a short note that records **one important decision**: what was the situation, what was decided, what else was considered and what it costs. They explain *why* Tenshi looks the way it does. Reading them is the fastest way to prepare "why did you design it like this?" interview questions.

Every ADR has the same format: **Status**, **Context**, **Decision**, **Alternatives considered**, **Consequences**, **Related guides and tests**. All of these are **accepted**. A decision that changes later gets a new ADR that supersedes the old one; old ADRs are not rewritten.

## Index

| # | Decision | Area |
|---|---|---|
| [0001](0001-framework-and-app-split.md) | `tenshi/` is the framework, `src/` is only the application | Structure |
| [0002](0002-one-role-per-user.md) | One role per user | Security |
| [0003](0003-same-schema-single-and-multi-tenant.md) | The same schema in single and multi-tenant mode | Multi-tenant |
| [0004](0004-unknown-payment-state.md) | An `unknown` payment state for ambiguous provider answers | Payments |
| [0005](0005-mandatory-idempotency-key.md) | The idempotency key is mandatory for payments and refunds | Payments |
| [0006](0006-append-only-credit-ledger.md) | An append-only credit ledger | AI credits |
| [0007](0007-402-insufficient-credits.md) | HTTP 402 when credits are not enough | AI credits |
| [0008](0008-modules-as-single-source-of-truth.md) | Modules (`defineModule` and `MODULES`) as the single source of truth | Structure |
| [0009](0009-ambient-transactions-and-savepoints.md) | Ambient transactions with savepoints | Data |
| [0010](0010-cache-store-abstraction.md) | A cache store abstraction (memory or Redis) | Performance |
| [0011](0011-resumable-agent-runs.md) | Agent runs that resume by re-execution with checkpoints | AI |
| [0012](0012-exact-vector-search.md) | Exact vector search over BLOBs, no vector index | AI |
| [0013](0013-prompt-registry-and-ab-testing.md) | A versioned prompt registry with A/B testing | AI |
| [0014](0014-mcp-tools-are-declared-routes.md) | MCP tools are declared routes, with no SDK | AI |
| [0015](0015-cross-process-invalidation-stamps.md) | Cross-process invalidation with version stamps | Performance |
| [0016](0016-native-cluster-pm2-optional.md) | Native Node cluster; pm2 is optional | Deployment |
| [0017](0017-contract-generated-from-code.md) | The API contract is generated from the code | Tooling |
| [0018](0018-tenant-filter-fails-closed.md) | The tenant filter fails closed | Multi-tenant |
| [0019](0019-generator-first.md) | Generator first: new modules are generated, then adapted | Tooling |
| [0020](0020-optional-dependencies.md) | Heavy or rarely used dependencies are optional | Dependencies |
| [0021](0021-roles-per-company.md) | Roles per company: templates copied on the first edit, and a level ladder | Multi-tenant |
| [0022](0022-english-api-with-stable-codes.md) | The API speaks English, with stable codes the client translates | API |
| [0023](0023-oauth-providers-as-a-registry.md) | Login providers as a registry (Strategy + Registry) | Authentication |
| [0024](0024-platform-console-and-support-access.md) | The platform console: suspend by status and support visits that are not memberships | Multi-tenant |
| [0025](0025-receipts-as-snapshots-and-trial-card-modes.md) | Receipts as snapshots with a gap-free number, and the trial with the card at the start or at the end | Billing |
| [0026](0026-card-on-file-and-the-two-ways-to-renew.md) | Tenshi charges the card on file for providers with no subscriptions, and a recurring plan renews by itself or is paid by hand | Billing |
| [0027](0027-pause-and-end-subscriptions-at-the-provider.md) | A subscription the provider renews is paused, re-priced or ended at the provider, and a failure there never blocks the company | Billing |
| [0028](0028-one-next-charge-and-the-paid-next-period.md) | One function says what the next period costs, and a period paid ahead keeps its plan until the old end | Billing |
| [0029](0029-company-branding-slug-and-contrast.md) | Company branding: the plan decides the level, the slug is stable and held after it is given up, and the color must pass a contrast check | Multi-tenant |
| [0030](0030-agency-access-is-resolved-not-copied.md) | Agencies: the access of the team is resolved on entry and never copied, and there is one level only | Multi-tenant |
| [0031](0031-plan-fit-block-voluntary-downgrade-pause-on-cancel.md) | Plan fit: block a voluntary downgrade, pause on cancel or expiry | Billing |
| [0032](0032-custom-domains-cname-txt-and-tls-outside.md) | Custom domains: subdomain plus CNAME, TXT ownership, on-demand TLS outside the app | Multi-tenant |
| [0033](0033-money-that-came-in-is-never-lost.md) | Money that came in is never lost, and nobody pays for what they do not have | Billing, payments |
| [0034](0034-one-sql-dialect-translated.md) | One SQL dialect, translated at the connection for PostgreSQL and SQL Server | Data |

## How to write a new ADR

1. Copy the format of an existing one and use the next number: `NNNN-short-name.md`.
2. Write it in plain words. A junior should understand the situation without reading the code.
3. State the alternatives you really considered and the cost you accept.
4. Add it to the table above. Never edit the decision of an accepted ADR: write a new one that supersedes it.

See also: [Architecture](../ARCHITECTURE.md), [Patterns](../PATTERNS.md), [SOLID](../SOLID.md).
