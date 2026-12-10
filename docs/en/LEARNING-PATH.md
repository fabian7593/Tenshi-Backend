# Learning path

> A route from the basics to the advanced topics. Follow the steps in order: each one builds on the previous. Every step has its guide (with an example, the reasoning, and interview questions) and the tests to study.

## Contents
- [How to use this path](#how-to-use-this-path)
- [The ten steps](#the-ten-steps)
- [Extra guides](#extra-guides)
- [Reference documents](#reference-documents)

## How to use this path
1. Do [Getting started](GETTING-STARTED.md) first, so you have a running API.
2. For each step: read the guide, run its example, open the tests named in "Study the tests", and do the exercise at the end of the guide.
3. When you can answer the interview questions of a guide without looking, go to the next step.
4. Unknown word? Look it up in the [Glossary](GLOSSARY.md).

## The ten steps

| # | Topic | Guide | Tests to study | You can then explain |
|---|---|---|---|---|
| 1 | **Layers and a request from end to end** | [Layers and a request](core/request-lifecycle.md) | `test/e2e/AuthAndCrud.e2e.test.ts`, `test/unit/GenericController.test.ts` | what each layer does and where a validation error is born |
| 2 | **Modules and the generator** | [Modules and the generator](core/modules-and-generator.md) | `test/e2e/ModuleGenerator.e2e.test.ts`, `test/e2e/SpecGenerator.e2e.test.ts` | why a module is one declaration and why we generate instead of copy-paste |
| 3 | **Auth, roles and permissions** | [Authentication](modules/auth.md), [2FA](modules/two-factor.md), [Roles and permissions](modules/roles-and-permissions.md) | `test/e2e/RbacSessions.e2e.test.ts`, `test/e2e/TwoFactor.e2e.test.ts`, `test/e2e/OAuth.e2e.test.ts` | JWT and sessions, one role per user, anti-escalation |
| 4 | **Transactions and concurrency** | [Transactions and concurrency](core/transactions-and-concurrency.md) | `test/integration/Transactions.test.ts`, `test/integration/TransactionScope.test.ts`, `test/e2e/Transactional.e2e.test.ts` | atomicity, savepoints, deadlock retry, row locks |
| 5 | **Multi-tenant** | [Multi-tenant](modules/multi-tenant.md) | `test/e2e/Organizations.e2e.test.ts`, `test/integration/Tenancy.test.ts` | tenant isolation that fails closed |
| 6 | **Payments and reconciliation** | [Billing](modules/billing.md), [Payments](modules/payments.md) | `test/e2e/Payments.e2e.test.ts`, `test/e2e/BillingPlans.e2e.test.ts`, `test/e2e/BillingMulti.e2e.test.ts` | idempotency keys, the `unknown` state, proration, coupons |
| 7 | **Cache** | [Cache](modules/cache.md) | `test/e2e/Cache.e2e.test.ts`, `test/unit/Cache.test.ts`, `test/unit/HttpCache.test.ts` | tags, single-flight, ETag, invalidation between processes |
| 8 | **Queue and agents** | [Queue and jobs](modules/queue-and-jobs.md), [AI and agents](modules/ai-and-agents.md), [AI credits](modules/credits.md) | `test/integration/JobQueue.test.ts`, `test/e2e/AgentRuns.e2e.test.ts`, `test/e2e/Credits.e2e.test.ts` | leases, retries, resumable runs, the credit ledger |
| 9 | **RAG and embeddings** | [Embeddings, RAG and semantic matching](modules/embeddings-and-rag.md) | `test/e2e/Rag.e2e.test.ts`, `test/e2e/Embeddings.e2e.test.ts` | vectors, hybrid search, RRF, citations |
| 10 | **Guardrails, MCP and evals** | [Guardrails](modules/guardrails.md), [MCP](modules/mcp.md), [Prompts and evals](modules/prompts-and-evals.md) | `test/unit/OwaspLlmTop10.test.ts`, `test/e2e/Mcp.e2e.test.ts`, `test/e2e/Prompts.e2e.test.ts`, `test/unit/Evals.test.ts` | prompt injection defenses, human approval, measuring AI quality |

## Extra guides
Read these when you need them; they follow the same template.

| Guide | When |
|---|---|
| [Choose the shape of your product](PRODUCT-SHAPES.md) | before `npm run tenshi init`: a plain SaaS or a SaaS with companies, and how to change it later |
| [Webhooks](modules/webhooks.md) | you send events to other systems |
| [Uploads](modules/uploads.md) | big files, resumable uploads, CSV imports |
| [OpenAPI, Postman and the client](modules/openapi-and-generator.md) | you change routes or publish an API contract |
| [Audit and logs](modules/audit-and-logs.md) | you need a trail of who did what |
| [Privacy](modules/privacy.md) | export and delete user data |
| [Notifications and email](modules/notifications-and-email.md) | you send email or in-app notices |
| [Languages (i18n)](modules/i18n.md) | your users speak more than one language, or only one that is not English |
| [Platform](modules/platform.md) | settings, feature flags, UDC, health checks |

## Reference documents
[Architecture](ARCHITECTURE.md) · [Patterns](PATTERNS.md) · [SOLID](SOLID.md) · [Conventions](CONVENTIONS.md) · [Configuration](CONFIGURATION.md) · [Deployment](DEPLOYMENT.md) · [Testing](TESTING.md) · [Upgrading](UPGRADING.md) · [Working with Claude](WORKING-WITH-CLAUDE.md) · [Glossary](GLOSSARY.md) · [Decisions (ADRs)](adr/README.md)

---
**Previous:** [Working with Claude](WORKING-WITH-CLAUDE.md) · **Next:** [Layers and a request](core/request-lifecycle.md) · **Index:** [Documentation index](README.md)
