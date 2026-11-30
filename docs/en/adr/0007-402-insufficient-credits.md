# 0007. HTTP 402 when credits are not enough

**Status:** accepted

## Context

When the AI credits of a user (or organization) run out, the API must say so in a way a client can act on. The candidates were 403, 409, 429 and 402.

## Decision

Answer **402 Payment Required** (`AICreditsError`, error code `insufficient_credits`).

- It means "this can be solved by paying or waiting": buy a pack, change plan, or wait for the next period. The client shows a "buy credits" screen.
- **409** stays for state conflicts (idempotency key reused, selling something that cannot be edited, an adjustment below zero).
- **403** stays for "you may not do this", whatever you pay.
- **429** stays for rate limits (try again in seconds).
- Calls without an owner (no user and no organization) are system calls and spend no credits. In multi-tenant mode a call outside any organization fails closed (403 `TENANT_REQUIRED`).
- For long agent runs, running out of credits (or reaching a plan's pause percentage) does not fail the run: it **pauses** it so the user can buy and continue ([ADR 0011](0011-resumable-agent-runs.md)).

## Alternatives considered

- **403 Forbidden.** Mixes authorization and billing; a client cannot tell them apart.
- **429 Too Many Requests.** Suggests "retry soon", which is false.
- **409 Conflict.** It is a valid reading, but it hides the one thing the client must do: pay.

## Consequences

- Clients must handle 402 on every AI route (and on MCP tools that use AI).
- When the credits module is on, every AI call with a user or organization needs credits, so an upgrade must grant credits first.
- 402 is rarely used by other APIs, so it needs a line in the API documentation (the OpenAPI document lists it as a component response).

## Related guides and tests

- [AI credits](../modules/credits.md), [AI and agents](../modules/ai-and-agents.md), [Layers and a request](../core/request-lifecycle.md)
- `test/unit/Credits.test.ts`, `test/e2e/Credits.e2e.test.ts`, `test/e2e/CreditsMulti.e2e.test.ts`
