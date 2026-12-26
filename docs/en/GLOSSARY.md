# Glossary

> The words used in every guide, one line each. Links point to the guide where you can see the term working.

## Contents
[The words of the product](#the-words-of-the-product)

[A](#a) · [B](#b) · [C](#c) · [D](#d) · [E](#e) · [F](#f) · [G](#g) · [I](#i) · [J](#j) · [L](#l) · [M](#m) · [O](#o) · [P](#p) · [R](#r) · [S](#s) · [T](#t) · [U](#u)

## The words of the product

The words you see on the screens and in every guide. The rest of the page has the words of the code.

- **Super admin.** You: who runs the SaaS and collects.
- **Company** (in the code, *organization*). Your customer: it has a plan, data and a team.
- **Owner.** The person who created the company, or received it from the previous owner. Chooses the plan.
- **Client workspace.** The space an agency gives to each of its clients.
- **Shape.** Who signs in and who pays: `personal`, `team`, `team-solo` or `agency` ([Product shapes](PRODUCT-SHAPES.md)).
- **Plan, limit, feature.** What you sell, how much it allows, and what it opens.
- **Preset.** A shortcut of the installer that turns on several modules at once.
- **Skill, plugin.** The instructions Claude Code follows for one task, and the package that brings them ([The skills](SKILLS.md)).
- **Contract.** The list of what the backend offers (`openapi.json`). The web is generated from it.
- **Webhook.** A message your SaaS sends to another system when something happens.

## A

### Adapter
A small class that hides a provider behind our own interface (for example Stripe behind `IPaymentProvider`), so you can swap providers without touching the rest. See [PATTERNS](PATTERNS.md).

### Agent run
A multi-step AI job that saves a checkpoint after every step, so it can pause, resume or stop without losing work. See [AI and agents](modules/ai-and-agents.md).

### Allow-list
A list of what is permitted (everything else is refused). MCP external servers must be on it. See [MCP](modules/mcp.md).

### Anti-escalation
The rule that nobody can give a role with more power than they hold. See [Roles and permissions](modules/roles-and-permissions.md).

### Audit trail
A table of who did what and when, written in the same transaction as the change. See [Audit and logs](modules/audit-and-logs.md).

## B

### Builder
A pattern that builds a complex object step by step. `RequestHandlerBuilder` builds the behavior of one route. See [Layers and a request](core/request-lifecycle.md).

## C

### Checkpoint
The saved result of one step of an agent run. On resume, finished steps are not repeated. See [AI and agents](modules/ai-and-agents.md).

### Circuit breaker
A pattern that stops calling a service that keeps failing. Tenshi does not have it: it uses retries, a second provider and the payment state `unknown`. See [PATTERNS](PATTERNS.md).

### Credit
The unit users spend on AI calls. Credits live in a wallet with an append-only ledger. See [AI credits](modules/credits.md).

## D

### Deadlock
Two transactions waiting for each other. The database cancels one; Tenshi retries it. See [Transactions and concurrency](core/transactions-and-concurrency.md).

### DTO
Data Transfer Object: the shape of data that enters and leaves a route. See [Layers and a request](core/request-lifecycle.md).

## E

### Embedding
A list of numbers that represents the meaning of a text, so similar texts are close. See [Embeddings, RAG and semantic matching](modules/embeddings-and-rag.md).

### ETag
A fingerprint of a response. If the client sends it back and nothing changed, the server answers 304 without a body. See [Cache](modules/cache.md).

### Eval
A repeatable test of AI behavior: a dataset of cases, a metric and a score. See [Prompts and evals](modules/prompts-and-evals.md).

### Event bus
The in-process channel where parts of the app publish and subscribe to events (`payment.succeeded`). See [PATTERNS](PATTERNS.md).

## F

### Fail closed
When something is unknown, refuse. The tenant filter does this: no tenant context, no data. See [Multi-tenant](modules/multi-tenant.md).

### Feature flag
A switch that turns a feature on or off, even per role or plan, without a deploy. See [Platform](modules/platform.md).

## G

### Guardrail
A check around an AI call (input or output) that blocks or cleans risky content. See [Guardrails](modules/guardrails.md).

## I

### Idempotency
Doing the same request many times has the same effect as doing it once. A payment sent 10 times with the same `Idempotency-Key` is charged once. See [Payments](modules/payments.md) and [ADR 0005](adr/0005-mandatory-idempotency-key.md).

### Idempotency key
The unique value the client sends (header `Idempotency-Key`) to identify one intended operation.

## J

### JWT
JSON Web Token: a signed text that proves who you are. Tenshi uses a short access token and a longer refresh token. See [Authentication](modules/auth.md).

## L

### Lease
A time-limited claim on a job. A worker that stops renewing it loses the job to another worker. See [Queue and jobs](modules/queue-and-jobs.md).

### Ledger
A table where rows are only added, never changed. The credit balance is the sum of its rows. See [AI credits](modules/credits.md) and [ADR 0006](adr/0006-append-only-credit-ledger.md).

### Lot
A bucket of credits with its own expiry (a period grant or a package). See [AI credits](modules/credits.md).

## M

### MCP
Model Context Protocol: a standard way for an AI to use tools. Tenshi can be a server and a client. See [MCP](modules/mcp.md).

### Migration
A versioned file that changes the database schema. Tenshi migrations are idempotent. See [Modules and the generator](core/modules-and-generator.md).

### Module
A folder that bundles routes, entities, migrations and permissions, declared with `defineModule`. See [Modules and the generator](core/modules-and-generator.md).

## O

### OpenAPI
A JSON description of every route of the API. Tenshi generates it from the code. See [OpenAPI](modules/openapi-and-generator.md).

### Optimistic concurrency
Assuming no conflict, and checking at the end (with a version or a conditional update). Compare with a pessimistic lock (`FOR UPDATE`).

## P

### Prompt injection
Text that tries to make the model ignore its instructions. See [Guardrails](modules/guardrails.md).

### Prompt registry
Versioned prompts stored in files and the database, with A/B tests and rollback. See [Prompts and evals](modules/prompts-and-evals.md).

## R

### RAG
Retrieval-Augmented Generation: search your documents first, then ask the model to answer using what was found. See [Embeddings, RAG and semantic matching](modules/embeddings-and-rag.md).

### Repository
The class that talks to the database for one entity. See [Layers and a request](core/request-lifecycle.md).

### RRF
Reciprocal Rank Fusion: a way to merge two ranked lists (keyword and vector search) by rank, not by score. See [Embeddings, RAG and semantic matching](modules/embeddings-and-rag.md).

## S

### Savepoint
A mark inside a transaction you can roll back to without losing the whole transaction. Nested `withTransaction` calls use them. See [Transactions and concurrency](core/transactions-and-concurrency.md).

### Seat
The place of one person who can enter a company: 5 seats, 5 people. Active members and pending invitations use one each. A price can be per seat. See [Billing](modules/billing.md#312-per-seat-billing).

### Single-flight
When many callers ask for the same missing value at once, only one computes it and the others wait for that result. See [Cache](modules/cache.md).

### SSRF
Server-Side Request Forgery: tricking the server into calling an internal address. Tenshi refuses private addresses in webhooks and MCP. See [Webhooks](modules/webhooks.md).

### State machine
A set of allowed states and transitions (a payment goes `pending` to `succeeded`, never back). See [Payments](modules/payments.md).

## T

### Tenant
One organization whose data must never mix with another's. See [Multi-tenant](modules/multi-tenant.md).

### Transaction
A group of database changes that all happen or none happen. See [Transactions and concurrency](core/transactions-and-concurrency.md).

### tus
An open protocol for resumable uploads. See [Uploads](modules/uploads.md).

## U

### Unit of Work
A pattern that groups changes into one transaction. See [PATTERNS](PATTERNS.md).

### Unknown (payment state)
The state of a payment whose outcome the provider did not confirm (a timeout). It is reconciled later, never guessed. See [Payments](modules/payments.md) and [ADR 0004](adr/0004-unknown-payment-state.md).

---
**Previous:** [Learning path](LEARNING-PATH.md) · **Next:** [Documentation index](README.md) · **Index:** [Documentation index](README.md)
