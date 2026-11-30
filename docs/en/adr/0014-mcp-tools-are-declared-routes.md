# 0014. MCP tools are declared routes, with no SDK

**Status:** accepted

## Context

The Model Context Protocol (MCP) lets an AI client call tools of a server. Tenshi already has routes with permissions, tenant filtering, credits, validation and audit. Writing every tool again as separate code would duplicate that logic and risk bypassing it.

## Decision

- **A tool is a route.** A module declares it in `mcpTools` (`name`, `description`, `operation: "POST /ai/chat"`, `permission`, `readOnly`, `fixed` values). A call runs **that same route in-process** with the identity of the MCP token, so the permission, the tenant, the credits, the validations, the audit and the limits of the route all apply exactly as for REST. The declared permission is also checked before (to list tools and to reject with an audit row). Only what is declared is offered.
- **No official SDK.** The protocol part Tenshi needs is about 500 lines (JSON-RPC, Streamable HTTP with JSON answers), and it must flow through Tenshi's own pipeline. The SDK would add many transitive packages (and, when this was decided, Express 5: Tenshi runs on Express 5 itself now). Mismatched versions of Express or Node should re-run the MCP tests.
- **Scoped tokens instead of OAuth 2.1** for the first version: tokens are revocable, expire, have a scope and are checked on every call. They die with "close all sessions". OAuth stays as a future improvement.
- **Stateless server** (no `Mcp-Session-Id`; GET and DELETE answer 405), valid by the specification and friendly to clusters.
- **External MCP servers** (the client side) have definitions **frozen at sync time** and reviewed by an admin, to defend from "rug pull" and tool-description poisoning. A platform allow-list and an SSRF guard protect the connection.
- `mcp.use_tools` is admin-only by default; `mcp.connect` goes to the client role (its tools are only what its role already allows by REST).
- Only declared prompts are exposed (`mcpPrompts`): publishing every system prompt would be a prompt-leak (LLM07). Audits record argument **names**, never values.

## Alternatives considered

- **Hand-written MCP tools with their own logic.** Duplicates and drifts.
- **The official SDK.** Convenient, but heavy, and it hides the pipeline we need to control.
- **OAuth 2.1 first.** Needs resource metadata, an authorization server, dynamic registration and PKCE; clients today configure a header token.

## Consequences

- Routes that stream (SSE) cannot be tools (the AI chat tool fixes `stream: false`); routes that read their own headers (`Idempotency-Key`, multipart) cannot be declared as they are.
- The in-process request imitates Node's request/response objects; a major Node or Express upgrade needs a test run of `McpServerParts`.
- Invalid JSON is answered by the body parser (a Tenshi 400), not by JSON-RPC `-32700`.

## Related guides and tests

- [MCP: server and client](../modules/mcp.md), [Guardrails](../modules/guardrails.md), [OpenAPI, Postman and the client](../modules/openapi-and-generator.md)
- `test/unit/McpServerParts.test.ts`, `test/unit/McpClientParts.test.ts`, `test/integration/Mcp.test.ts`, `test/e2e/Mcp.e2e.test.ts`, `test/e2e/McpMulti.e2e.test.ts`
