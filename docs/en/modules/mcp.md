# MCP: server and client

> **Modules covered:** `mcp`
> **Level:** advanced  ·  **Reading time:** 20 min

## Contents

- [1. What it is and what it is for](#1-what-it-is-and-what-it-is-for)
- [2. A small, complete example](#2-a-small-complete-example)
- [3. How it works inside](#3-how-it-works-inside)
- [4. Why it was built this way](#4-why-it-was-built-this-way)
- [5. What it protects](#5-what-it-protects)
- [6. Study the tests](#6-study-the-tests)
- [7. For interviews](#7-for-interviews)
- [8. Try it yourself](#8-try-it-yourself)

## 1. What it is and what it is for

**MCP** (Model Context Protocol) is a common language that lets an AI assistant use "tools" of other programs: search a database, create a page, read a calendar. Instead of every assistant inventing its own plug, MCP defines one. A tool has a name, a description and the data it accepts.

Tenshi speaks MCP in **two directions**. It helps to keep them apart:

| | Tenshi as **SERVER** | Tenshi as **CLIENT** |
|---|---|---|
| Who is the AI? | An **outside** assistant (a desktop assistant, an editor) that belongs to one of your users. | **Your own** agents (the agent runs of [AI and agents](ai-and-agents.md)). |
| What does it use? | The tools of **your app**. | The tools of **other systems**. |
| What are the tools? | Routes that your modules **declare** (`mcpTools`). When called, the route runs inside your process, exactly as if the user had called it by REST. | The tools of external MCP servers that an admin put in an **allow-list**. |
| How does it prove who it is? | An **MCP token** (`tmcp_...`) that the user creates. | Credentials that the admin stored, **encrypted**. |
| Where is the control? | Permissions of the user + the scope of the token. | The allow-list + the human approval per tool. |

The module is **off by default** (`MODULES.mcp`). While it is off its routes answer 404 and Tenshi calls no external server.

## 2. A small, complete example

All responses below are real (fake AI provider, a fake external MCP server on the local machine). The external server is named `docs` here.

### Part A. Tenshi as SERVER: an outside assistant uses your app

**A1. The user creates an MCP token.** It is shown **once**. We ask for a token limited to one tool.

```bash
curl -X POST http://localhost:3000/mcp/tokens \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "name": "My assistant", "tools": ["ai_chat"], "expires_in_days": 30 }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 100,
    "name": "My assistant",
    "token_prefix": "tmcp_xxxxxxx",
    "tools": ["ai_chat"],
    "organization_id": null,
    "status": "active",
    "expires_at": "2026-12-30T00:18:13.627Z",
    "last_used_at": null,
    "revoked_date": null,
    "created_date": "2026-11-30T00:18:13.000Z",
    "token": "<mcp-token>"
  },
  "info": "The MCP token was created: copy it now, it is not shown again"
}
```

| Field | Meaning |
|---|---|
| `token` | The secret (`tmcp_` + 43 random characters). **Only this response has it.** Tenshi keeps only its SHA-256. |
| `token_prefix` | The first 12 characters, so you can recognize the token in the list. |
| `tools` | The scope: only these tools. `null` means every tool the user's role may use. |
| `expires_at` | At most `MCP.SERVER.TOKEN_DAYS` (90) days. |

`GET /mcp/tokens` lists your tokens with the same fields but never the `token`.

**A2. The assistant says hello** (`initialize`) with `Authorization: Bearer <mcp-token>`. There is no JWT and no API key on this endpoint.

```bash
curl -X POST http://localhost:3000/mcp \
  -H "Authorization: Bearer {{mcp_token}}" -H "Content-Type: application/json" \
  -d '{ "jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "my-client", "version": "1.0" } } }'
```

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "protocolVersion": "2025-06-18",
    "capabilities": { "tools": { "listChanged": false }, "prompts": { "listChanged": false } },
    "serverInfo": { "name": "Tenshi", "version": "1.0.0" },
    "instructions": "The tools of this server run the routes of the application with the permissions of your account."
  }
}
```

**A3. It asks which tools it may use** (`tools/list`). A token with `tools: ["ai_chat"]` sees only that one. A token without scope, for a normal user, sees these six: `ai_chat`, `ai_get_conversation`, `rag_ask`, `rag_documents`, `rag_search`, `report_query`. Here is the entry of `ai_chat`, with two of its arguments; the input schema is built from your `openapi.json`:

```json
{
  "name": "ai_chat",
  "description": "Chat with the assistant of the application. Send conversation_id to go on with an earlier conversation; the answer has it.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "message": { "type": "string", "minLength": 1, "description": "What the user says" },
      "conversation_id": { "type": "string", "description": "A conversation of the user to go on with" }
    },
    "additionalProperties": false
  },
  "annotations": { "readOnlyHint": false, "destructiveHint": true, "openWorldHint": false }
}
```

**A4. It calls the tool** (`tools/call`):

```bash
curl -X POST http://localhost:3000/mcp -H "Authorization: Bearer {{mcp_token}}" -H "Content-Type: application/json" \
  -d '{ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": { "name": "ai_chat", "arguments": { "message": "Hello over MCP" } } }'
```

```json
{
  "jsonrpc": "2.0",
  "id": 4,
  "result": {
    "content": [
      { "type": "text",
        "text": "{\"conversation_id\":\"55c6ee7a-44fa-483a-a2f7-aa262ca25f22\",\"answer\":\"You said: Hello over MCP\",\"finish_reason\":\"stop\",\"usage\":{\"input_tokens\":22,\"output_tokens\":6,\"total_tokens\":28},\"model\":\"fake-chat\",\"provider\":\"fake\",\"latency_ms\":0}" }
    ]
  }
}
```

The `text` is the `data` that `POST /ai/chat` would have answered. The route ran for real: same permission, same tenant, same AI credits, same audit.

**A5. What happens when it should not.**

A tool outside the scope of the token (`ai_get_conversation`):

```json
{ "jsonrpc": "2.0", "id": 5,
  "error": { "code": -32003, "message": "The MCP token cannot use the tool ai_get_conversation (it is not in its tools)" } }
```

No token: HTTP 401 with the header `WWW-Authenticate: Bearer realm="mcp"` and

```json
{ "jsonrpc": "2.0", "id": 1,
  "error": { "code": -32001, "message": "Send an MCP token: Authorization: Bearer tmcp_... (POST /mcp/tokens creates one)" } }
```

**A6. Revoke.** `DELETE /mcp/tokens/100` answers the token with `"status": "revoked"` and `"info": "The MCP token was revoked: it stops working at once"`. The next call with it: HTTP 401, `"message": "The MCP token is not valid"`. The same 401 happens to **every** token of the user after `POST /auth/logout_all` ("close all sessions").

### Part B. Tenshi as CLIENT: your agents use a tool of another system

The story: an admin lets agents use the tool `search` (free) and the tool `create_page` (which changes something outside, so a person must approve every call) of an external documents server.

**B1. The admin adds the server to the allow-list.** Credentials are sent once and never come back.

```bash
curl -X POST http://localhost:3000/mcp/servers \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "name": "docs", "url": "https://docs.example.com/mcp", "description": "The documents of the company",
        "auth_type": "header", "auth_header": "X-Api-Key", "credentials": "{{docs_api_key}}",
        "tools": [ { "name": "search", "approval": false }, { "name": "create_page", "approval": true } ] }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 31,
    "name": "docs",
    "url": "https://docs.example.com/mcp",
    "description": "The documents of the company",
    "auth_type": "header",
    "auth_header": "X-Api-Key",
    "has_credentials": true,
    "tools": [
      { "name": "search", "approval": false, "synced": false, "description": null },
      { "name": "create_page", "approval": true, "synced": false, "description": null }
    ],
    "synced_date": null,
    "timeout_ms": 15000,
    "is_active": true,
    "created_date": "2026-11-30T00:18:16.000Z",
    "updated_date": null
  },
  "info": "The MCP server was added to the allowlist: sync it (POST /mcp/servers/:id/sync) to offer its tools"
}
```

| Field | Meaning |
|---|---|
| `name` | Lowercase letters, digits, `_`, at most 20. **Never changes.** The model sees the tools as `docs__search`, `docs__create_page`. |
| `has_credentials` | `true`. The secret itself is **never** returned. |
| `tools[].approval` | `true` (the default since 3.2.6) = a person approves every call of that tool first. `false` lets it run alone, except when it would take out data of the app after the model read a text from outside ([why](guardrails.md#an-attack-in-a-language-nobody-foresaw)). |
| `tools[].synced` | Whether the last sync checked this tool. Agents are offered only synced tools. |

**B2. The admin syncs.** Tenshi connects to the server, reads `tools/list` and keeps the **checked** definitions of the allowed tools.

```bash
curl -X POST http://localhost:3000/mcp/servers/31/sync -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "data": {
    "server": {
      "id": 31, "name": "docs", "has_credentials": true, "synced_date": "2026-11-30T00:18:16.591Z", "is_active": true,
      "tools": [
        { "name": "search", "approval": false, "synced": true, "description": "Searches the documents" },
        { "name": "create_page", "approval": true, "synced": true, "description": "Creates a page in the documents" }
      ]
    },
    "remote_tools": [
      { "name": "search", "description": "Searches the documents", "allowed": true, "refused": null },
      { "name": "create_page", "description": "Creates a page in the documents", "allowed": true, "refused": null }
    ],
    "missing": []
  },
  "info": "The tools of the MCP server were read and checked"
}
```

`remote_tools` lists everything the remote server offers; `allowed` says if the admin allowed it and `refused` gives the reason when a description was rejected (see "tool poisoning" below). `missing` names allowed tools the server no longer has.

**B3. An agent run uses the tool and pauses for approval.** The agent run `writer` loads the tools with `externalMcpTools(["docs"])`. The model asks to call `docs__create_page`. Because that tool has `approval: true`, the run **pauses before calling it**. `POST /ai/runs` starts it, and then `GET /ai/runs/{id}` shows:

```json
{
  "data": {
    "id": "b374bbd0-4693-4f4b-bbde-caf9cd70ad41",
    "name": "docs-writer",
    "status": "paused",
    "pause": {
      "reason": "approval",
      "message": "We stopped before \"docs__create_page\", an action that changes something outside. Do you approve it?",
      "detail": { "step": 0, "agent": "writer", "tool": "docs__create_page", "arguments": { "title": "Refunds" } },
      "actions": [
        { "action": "continue", "body": { "approve": true } },
        { "action": "continue", "body": { "approve": false } },
        { "action": "close", "body": null }
      ]
    },
    "steps_count": 1,
    "steps": [
      { "index": 0, "agent": "writer", "kind": "agent", "status": "awaiting_approval",
        "summary": "waiting for approval of the tool docs__create_page", "provider": "fake", "model": "fake-chat", "tool_calls": [] }
    ]
  }
}
```

`pause.detail` is what your screen shows to the person: **which tool** (`docs__create_page`) and **with what data** (`{ "title": "Refunds" }`). At this moment the external server has received **zero** tool calls (the test counted).

**B4. The person approves** (or rejects with `{ "approve": false }`):

```bash
curl -X POST http://localhost:3000/ai/runs/b374bbd0-4693-4f4b-bbde-caf9cd70ad41/continue \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "approve": true }'
```

The answer is the run with `"status": "queued"` and `"info": "The run goes on from its last step"`.

**B5. The run finishes.** `GET /ai/runs/{id}` now says `"status": "completed"`, `"output": "The page is ready."`, and the step has `"tool_calls": [ { "name": "docs__create_page", "status": "ok", "duration_ms": 93 } ]`. What the external server saw is, in order:

```json
{ "calls_before_approval": 0,
  "calls_after": 1,
  "last_call": { "name": "create_page", "arguments": { "title": "Refunds" },
                 "has_api_key_header": true,
                 "idempotency_key": "b374bbd0-4693-4f4b-bbde-caf9cd70ad41:0:c1" } }
```

The credentials traveled in the `X-Api-Key` header and the call carries an **idempotency key**, so if the worker dies and the call is repeated, the remote server can recognize it. If the person had sent `{ "approve": false }`, the tool would not be called at all and the model would be told it was rejected.

Also real: the endpoints in order are `POST /mcp/servers` → `POST /mcp/servers/{id}/sync` → `POST /ai/runs` → `GET /ai/runs/{id}` (paused) → `POST /ai/runs/{id}/continue` → `GET /ai/runs/{id}` (completed). To change whether a tool needs approval later: `PUT /mcp/servers/31` with the full list `{ "tools": [ { "name": "search", "approval": false }, { "name": "create_page", "approval": false } ] }`.

**B6. A server that is not in the list.** Real errors from calling the code with names that are not allowed (no connection is opened):

```
not_allowed:      The MCP server "not_in_the_list" is not in the allowlist of Tenshi (or it is not active)
tool_not_allowed: The tool "delete_everything" is not one of the allowed tools of the MCP server "docs"
```

Both are audited as security events (`mcp.external_call_refused`).

## 3. How it works inside

### (a) What each side does

```mermaid
flowchart LR
    subgraph OUT[Outside assistant of a user]
      A[MCP client]
    end
    subgraph T[Your Tenshi app]
      E[POST /mcp] --> C[Catalog: declared tools only]
      C --> R[The route, in process, as the user]
      AG[Agent run] --> X[externalMcpTools]
      X --> D[McpServerDirectory: allow-list]
    end
    subgraph EXT[External MCP server]
      S[docs]
    end
    A -- "Bearer tmcp_..." --> E
    D -- "credentials in a header, https" --> S
```

**Server side.** Each module declares what it offers in `defineModule`:

```ts
mcpTools: [ { name: "ai_chat", operation: "POST /ai/chat", permission: "ai.create", fixed: { stream: false },
              description: "Chat with the assistant of the application." } ]
```

- `operation` is a route of your app; `permission` is the same one that route checks; `fixed` are values always sent that the model does not see; `readOnly` marks reading tools.
- 3.1.22: the agents of the app get these same tools as the person who starts the run ([AI and agents](ai-and-agents.md)): a `readOnly` tool runs alone, any other one waits for the approval of the person. `forAgents: false` keeps a tool for MCP clients only (the tools of `/ai` are never offered to the agents), and `hidden: ["token", "accept_url"]` keeps keys of the answer from every model and from the steps of a run (`organization_invite`: the link goes only by email). The modules of Tenshi add `organization_members`, `organization_roles`, `organization_invite` (multi-tenant mode) and `rag_documents`.
- 3.1.23: write a tool for the model, not for the route. `arguments: { q: "Part of a name. Leave it out for everybody" }` offers only these optional arguments, in these words (pages, sorts and dates stay out: a small model fills in every filter it sees; a required argument is always offered). `fields: ["first_name", "email", "role_code"]` keeps only these keys of each row: fewer tokens, and no identifiers in the answer. Agents also get a note when a filter left the list empty, or when the rows are a page of a longer list.
- 3.1.24: `texts: async (args, person) => ({ role_code: "Collaborator" })` says how the person who approves a call reads the values that are codes, in their language. They go in the detail of the pause beside the exact arguments, never instead of them, and may name one the model left out (its default).
- 3.1.25: `prepare: async person => ({ description, inputSchema })` writes the tool for each person, or leaves it out with `null` (`report_query` names the data that person may ask, and nothing else). 3.1.27: `person` also has their `role` and `isAdmin` here, and `organization_invite` names the roles that person may give, so a model cannot make one up. `card: async (args, person) => ({ kind: "report", data: { query } })` says what the chat draws under the answer. The message keeps it, so `data` must say what to ask again, never the answer.
- Nothing else is exposed: no automatic "all routes". Two enabled modules cannot declare the same tool name (the app does not start). A tool whose route is not in `openapi.json` is not offered (run `npm run contract`).
- On `tools/call`, Tenshi builds a request to its own route **inside the process** (no network), with the identity of the token. A field of the body that is also a query parameter goes in the body. It goes through the same layers as REST: role/permission, tenant, DTO validation, AI credits, rate limits, audit. The answer is the `data` of the route as text; a 4xx/5xx becomes `isError` with the status and message.
- `GET /mcp/tools` shows the user what their MCP client will see. `prompts/list` and `prompts/get` serve only the registry prompts that a module declares in `mcpPrompts` (not all prompts: that would leak system prompts).
- The endpoint is stateless: no sessions, so `GET /mcp` and `DELETE /mcp` answer 405 and a cluster needs nothing shared. Protocol: JSON-RPC 2.0, revisions `2025-06-18` (preferred), `2025-03-26` and `2024-11-05`. Errors: `-32601` unknown method, `-32602` bad arguments, `-32003` not allowed, `-32001` bad token.

**Client side.** `externalMcpTools(["docs"])` returns tools for the agent tool loop. Each is named `docs__<tool>`; `sideEffects` is the `approval` flag; every one needs the permission `mcp.use_tools` for the user of the run (guardrail `tool_policy`, see [Guardrails](guardrails.md)); what a tool answers reaches the model **fenced as untrusted data**.

### (b) The allow-list of external servers

- **Who manages it:** an admin, with the permission `mcp.manage` (granted to the admin role only). It is a table of the platform (`mcp_servers`), not per organization. Routes: `GET/POST /mcp/servers`, `GET/PUT/DELETE /mcp/servers/:id`, `POST /mcp/servers/:id/sync`. Every change is a transaction and a **security** audit event (`mcp_server.created|updated|deleted|synced`), never with the secret.
- **A server that is not in it:** Tenshi **never connects**. `McpServerDirectory` is the only place that builds an MCP client. A name that is missing, inactive or deleted is refused **before any network connection** (`not_allowed`), and a tool that the admin did not allow is refused too (`tool_not_allowed`).
- **The URL is checked** like a webhook URL: only `http`/`https` (**`https` is mandatory in production**), no user or password inside, and (SSRF protection) it must not resolve to a private, loopback or link-local address. This is checked when the server is added and again before every call and at connect time (no DNS rebinding). `MCP.CLIENT.BLOCK_PRIVATE_NETWORKS` is `"auto"` (blocks in production only); `MCP.CLIENT.ALLOWED_HOSTS` lists hosts you trust. Redirects are **not followed** (a 3xx is an error, so credentials never travel to another host). A call has a timeout (`MCP.CLIENT.TIMEOUT_MS`, 15 s) and a size limit (`MAX_RESPONSE_BYTES`, 1 MB).
- **What the model sees is what the admin reviewed.** At sync Tenshi keeps only the definitions of the allowed tools, after checks: a valid name, a description without instructions for the model (a **tool poisoning** attempt is refused), and an input schema cleaned to plain data (no `pattern`, which could hang the validator with a bad regular expression; limited depth and size). If the server changes a description later, nothing changes until the next sync. A new URL forgets the stored definitions.

### (c) Credentials

1. The admin sends the secret once in `credentials`. Tenshi encrypts it with **AES-256-GCM** using the key `MCP.ENCRYPTION_KEY` and stores `credentials_encrypted` in the database (format `v1.<iv>.<tag>.<data>`; the test confirmed it does not contain the secret). The encryption is bound to the server name: copying the value into another row does not decrypt.
2. The key is a **configuration value read from the environment variable `TENSHI_MCP_ENCRYPTION_KEY`**, never written in a file you commit. In production it must have at least 32 random characters (the startup guard checks it).
3. The API **never returns** the secret: only `has_credentials: true`. Audit events never contain it.
4. The secret is **decrypted only in memory, at the moment of the call**, and sent in a request header: `Authorization: Bearer <secret>` (`auth_type: "bearer"`) or the header you name (`auth_type: "header"`, for example `X-Api-Key`). Because it is a header, **https is mandatory in production** (otherwise anyone on the path could read it).
5. **If the key is lost or changed:** the stored secrets cannot be decrypted. Real error: `SecretBoxError: The stored secret cannot be decrypted (another key, a changed value or another owner)`. Calls to servers with credentials fail until the admin sends the credentials again (`PUT /mcp/servers/:id` with `credentials`), which encrypts them with the current key. There is no recovery of the old secret: that is the point. **Rotating the key** therefore means: set the new key, then re-enter every server's credentials. If the key is empty, a server with credentials cannot be created and the routes answer 503 (`not_configured`): `A server with credentials needs MCP.ENCRYPTION_KEY (TENSHI_MCP_ENCRYPTION_KEY) to keep them encrypted`. Keep a copy of the key in your secret manager.

### (d) Human approval, configurable

- The admin marks `approval: true|false` **per tool**, in the allow-list (`POST /mcp/servers`, or later `PUT /mcp/servers/:id` with `tools`).
- A tool with `approval: true` is a tool "with side effects" for the agent loop. When the model asks for it, the run **pauses** (`reason: "approval"`) **before** the call, and the run stores the exact tool and arguments (`pause.detail`).
- The endpoints, in order: `GET /ai/runs/{id}` (or the SSE `GET /ai/runs/{id}/events`, which ends with a `pause` event) shows the pause → the person sends `POST /ai/runs/{id}/continue` with `{ "approve": true }` or `{ "approve": false }` (or `POST /ai/runs/{id}/close` to stop) → only the owner of the run can do it.
- After an injection is detected in any tool result, **every** tool with side effects waits for a person even if your code has an auto-approve hook.
- Each call is audited (`mcp.external_tool_called`: server, tool, ok, duration, run; never the data).

### (e) MCP server tokens

- **Create:** `POST /mcp/tokens { name, tools?, expires_in_days? | expires_at? }` with a normal JWT and the permission `mcp.connect` (admin and client roles have it). The token is `tmcp_` + 256 random bits; only its SHA-256 and its first 12 characters are stored; it is shown once.
- **Scopes:** `tools` is a list of tool names (see `GET /mcp/tools`). A scope narrows; it never gives more than the role. Without it: every tool the role may use.
- **Expiry:** `expires_in_days` or an end date `expires_at`, at most `MCP.SERVER.TOKEN_DAYS` (90, also the default). A user may have at most `MCP.SERVER.MAX_TOKENS_PER_USER` (10) working tokens at once (409 otherwise).
- **Checked on every request:** it exists, is not revoked, not expired; the user is active and did **not close all sessions after the token was created** (`POST /auth/logout_all` or a password reset kills every MCP token of that user); in multi-tenant mode the user is still an active member of the organization of the token; and the role has `mcp.connect`. A failed check is HTTP 401 `The MCP token is not valid` (no hint of why) and an `mcp.auth_failed` audit event. Two refusals say why, with 403, because the person can act on them: the role lost `mcp.connect`, or the company of the token turned off "Connect your AI" (see (f)).
- **Revoke:** `DELETE /mcp/tokens/:id`, effective at once.
- **Connect a client over HTTP.** In your MCP client's configuration (the exact file depends on the client) give the URL and the header:

```json
{ "mcpServers": { "my-app": {
    "url": "https://your-app.example.com/mcp",
    "headers": { "Authorization": "Bearer {{mcp_token}}" } } } }
```

- **Connect a client over stdio** (for development; many desktop clients only start local programs). `npm run mcp:stdio` is a small bridge that sends every line to `POST /mcp` of a running Tenshi. The token is **never an argument**: it comes from the environment variable `TENSHI_MCP_TOKEN` that the client sets in its own configuration. `TENSHI_MCP_URL` is optional (default `http://localhost:<SERVER.PORT>/mcp`). Messages for humans go to stderr, only answers go to stdout.

```json
{ "mcpServers": { "my-app": {
    "command": "npm",
    "args": ["run", "mcp:stdio", "--silent"],
    "cwd": "./path/to/your/tenshi/app",
    "env": { "TENSHI_MCP_TOKEN": "{{mcp_token}}", "TENSHI_MCP_URL": "http://localhost:3000/mcp" } } } }
```

(`--silent` keeps npm from printing its own banner into the stream.)

### (f) Connect your AI and AI tools (the screens of phase 4)

Two screens of the web sit on these routes. Who uses each one:

| Screen | Who | What they do | Example in a known SaaS |
|---|---|---|---|
| **Connect your AI** (account) | Any person with `mcp.connect` (member, admin, owner) | Makes a token with a name and an end date, copies it once, pastes it into Claude Desktop or Cursor, sees where it was last used, revokes it. | The "personal access tokens" of GitHub or Notion. |
| **Connect your AI** (company) | The owner or an admin of the company (`mcp.organization`) | Turns on or off, for the whole company, that its people connect their own AI. | The switch of Slack that lets a workspace block third-party apps. |
| **AI tools** (platform) | The super admin (`mcp.manage`) | Adds an external MCP server, syncs it, chooses which of its tools the agents of the app may call, removes it. | The "connectors" page of a workspace admin. |

- **`GET /mcp/connect`** answers what the screen needs in one call: `server_url` (the address clients use, from `MCP.SERVER.PUBLIC_URL`; `null` when it is empty, and the web then shows the address of the API it knows), `token_days`, `max_tokens`, `tokens_in_use` (working tokens of the person in every company, the number the limit counts) and `organization` (`null` without a company, else `{ "tokens_allowed": true|false }`).
- **The end date.** `POST /mcp/tokens` also takes `expires_at` (a date and time, for example `2027-01-31T23:59:59Z`) instead of `expires_in_days`: after now and at most `MCP.SERVER.TOKEN_DAYS` days ahead. Sending both is a 400.
- **The company of the session.** In multi-tenant mode `GET /mcp/tokens` lists only the tokens made in the company of the session (without a company, the ones made without one), and `DELETE /mcp/tokens/:id` of a token of another company is a 404. A token is always made in the company of the session and works only there. In single-tenant mode nothing changes.
- **Where it was last used.** When a client says hello (`initialize`), its name (`clientInfo.name`, for example `claude-ai` or `cursor-vscode`) is kept as `last_client` beside `last_used_at`, as plain text of at most 100 characters.
- **The switch of a company.** `GET /mcp/organization` and `PUT /mcp/organization { "tokens_allowed": false }` (permission `mcp.organization`, scope organization, owner and admin roles). A company that never decided allows it (no row in `mcp_organization_settings`). Turned off: no new token there (403, reason `organization_off`), and every token made there stops **at once** with 403 and a sentence the client can show: `Your company does not let its people connect their own AI now (its owner or an admin can turn it on)`. The tokens are not revoked: turned on again, they work again. Each change is a security audit event `mcp.organization_changed` (`changes: { connect_allowed }`).
- **The tools a server offers.** A server may be added without `tools`. `POST /mcp/servers/:id/sync` keeps the list of every tool the server offered (`offered: [{ name, description, refused, allowed }]` in the answers): `refused` says why one can never be allowed (for example, its description has instructions for the model), `allowed` whether it is in the allow-list. The super admin chooses with `PUT /mcp/servers/:id { "tools": [...] }` (an empty list is fine) and syncs again: only allowed and synced tools reach the agents. A new URL forgets the list.

### Routes and permissions

| Route | Permission | Who |
|---|---|---|
| `POST /mcp` | MCP token + role with `mcp.connect` | An MCP client |
| `GET /mcp/tools`, `GET /mcp/connect`, `GET/POST /mcp/tokens`, `DELETE /mcp/tokens/:id` | `mcp.connect` | Admin, client |
| `GET/PUT /mcp/organization` | `mcp.organization` (organization scope) | Owner, admin of the company |
| `GET/POST /mcp/servers`, `GET/PUT/DELETE /mcp/servers/:id`, `POST /mcp/servers/:id/sync` | `mcp.manage` | Admin |
| Using external tools in an agent run | `mcp.use_tools` | Admin by default |

Audited as security events: `mcp.tool_called` (names of the arguments, never their values), `mcp.tool_denied`, `mcp.auth_failed`, `mcp.token_created`, `mcp.token_revoked`, `mcp_server.created|updated|deleted|synced`, `mcp.external_tool_called`, `mcp.external_call_refused`, `mcp.organization_changed`.

Configuration (see [CONFIGURATION.md](../CONFIGURATION.md)): `MODULES.mcp` (false), `MCP.ENCRYPTION_KEY` (env `TENSHI_MCP_ENCRYPTION_KEY`), `MCP.SERVER.{PUBLIC_URL "", RATE_LIMIT 60/min, TOKEN_DAYS 90, MAX_TOKENS_PER_USER 10, TIMEOUT_MS 120000, MAX_RESULT_CHARS 100000}`, `MCP.CLIENT.{TIMEOUT_MS 15000, MAX_RESPONSE_BYTES 1000000, MAX_RESULT_CHARS 8000, BLOCK_PRIVATE_NETWORKS "auto", ALLOWED_HOSTS []}`.

## 4. Why it was built this way

- **MCP tools are declared routes, run in process** ([ADR 0014](../adr/0014-mcp-tools-are-declared-routes.md)). The alternative was to write each tool's logic twice, or to expose every route automatically. A tool that is a route passes exactly through the same permission, tenant, credits, validation and audit as REST, and exposing only what a module declares avoids leaking admin routes. The cost: a tool must have its route in `openapi.json`, and routes that stream or read multipart files cannot be tools.
- **Resumable runs** ([ADR 0011](../adr/0011-resumable-agent-runs.md)) make the approval pause cheap: the run is saved at the step before the tool and goes on after the decision, even days later.
- **Optional dependencies** ([ADR 0020](../adr/0020-optional-dependencies.md)): Tenshi implements the small part of MCP it needs (about 500 lines) instead of adding the official SDK, which brings a different Express version and many packages that would have to go through Tenshi's own token, tenant and audit pipeline anyway.
- **Scoped tokens instead of OAuth 2.1.** MCP clients today configure a header. A token that is revocable, expiring, scoped and re-checked on each request gives the security; OAuth is a possible future improvement.
- **A token dies with `logout_all`.** A compromised account is cleaned with one gesture.
- **Stateless server.** The specification allows it and it works in a cluster with nothing shared.
- **Frozen tool definitions.** Defence against "rug pull" (a server changes a description after the admin trusted it) and against poisoned descriptions.
- **Cost accepted:** one more module to operate, a platform-wide (not per-organization) allow-list, and an encryption key that you must keep safe.

## 5. What it protects

- **A stolen database** gives no working MCP tokens (only hashes) and no external credentials (encrypted, bound to the server name).
- **A stolen token** is limited by scope, expiry and revocation, and dies with `logout_all`. It never gives more than the user's role. A token of organization A cannot read data of B (the route runs in the tenant of the token; leaving the organization switches the token off), and the owner of a company can stop every token of its people at once.
- **SSRF and credential leaks:** only allow-listed URLs, private addresses blocked in production, no redirects, https in production.
- **Prompt injection through a tool:** results are fenced as data, descriptions are checked, side-effect tools need a person.
- **Excessive agency:** per-tool approval, `mcp.use_tools` permission, and the pause stores the exact arguments the person is approving.
- **Money:** MCP calls to AI routes charge the user's AI credits (402 without them).
- **Audit:** every call and refusal is recorded, with argument names but never values.
- Common mistakes avoided: token as a command argument (shell history), secrets returned by an API, trusting a server because it answered once.

## 6. Study the tests

| File | What to look for |
|---|---|
| `test/e2e/Mcp.e2e.test.ts` | `a user creates MCP tokens: shown once, listed without the token...`; `lists only the declared tools the role may use`; `refuses a request without a valid token (401, audited)...`; `a call runs its route as the user: audited, and the credits of the AI are charged (402 without them)`; `the admin keeps the allowlist of external servers: ... the credentials are never answered`. |
| `test/e2e/McpMulti.e2e.test.ts` | `the same user does not see the data of an organization with the token of another one`; `leaving an organization stops the token of that organization at once`. |
| `test/e2e/McpConnect.e2e.test.ts` | `REQUIRED: a token of company A never reads nor changes anything of company B, and never does more than its person may`; `a company turns off the tokens of its people...`; `AI tools: the super admin adds a server without tools, syncs it, chooses among the tools it offers...`. |
| `test/unit/McpConnect.test.ts` | The end date, the switch of a company (403 in words), the tokens of the company of the session, `last_client`, `offered`, `MCP.SERVER.PUBLIC_URL`. |
| `test/integration/Mcp.test.ts` | `a server out of the allowlist, an inactive one and a tool it does not allow are refused before any connection`; `gives the agents one tool per allowed and synced tool; the approval of a person pauses the run`; `a tool answer with injected instructions changes nothing...`; `the tools run only for a user who has mcp.use_tools in the run`. |
| `test/unit/McpServerParts.test.ts` | `describe: the MCP tokens` (`are checked on every request: unknown, revoked, expired...`); `the identity of a user without a JWT` (sessions closed); `every tool the modules of the application declare has its route in openapi.json`; `describe: the stdio bridge for development`. |
| `test/unit/McpClientParts.test.ts` | `refuses a bad name, a schema too big and a description with instructions for the model ("tool poisoning")`; `keeps the credentials encrypted for one server, and they only decrypt for it`; `checks the URL of a server like the URL of a webhook (SSRF)`; `never follows a redirect...`. |
| `test/support/FakeMcpServer.ts` | The fake external server on 127.0.0.1 used by the tests: no real network. |

## 7. For interviews

**Q:** What is MCP and what does Tenshi do with it?
**A:** MCP is a protocol for assistants to use tools. Tenshi is a **server** (an outside assistant uses the tools your modules declare, as routes run in process) and a **client** (its own agents use tools of external servers from an admin allow-list).

**Q:** How do you stop an MCP tool from bypassing your security?
**A:** A tool is a declared route executed inside the process with the identity of the token, so the same permission check, tenant filter, validation, credits and audit apply. The token's scope can only narrow, and the permission is checked again before the call.

**Q:** How do you store the credentials of external servers?
**A:** AES-256-GCM with a key from an environment variable, bound to the server name, never returned by the API, decrypted only in memory at call time and sent in a header over https. If the key is lost, secrets cannot be recovered and must be entered again.

**Q:** How does the human-in-the-loop approval work?
**A:** The admin marks `approval` per tool. The tool becomes a tool with side effects for the agent loop, so the run pauses before calling it with the tool and arguments saved. A person calls `continue` with `approve` true or false; the run resumes from its checkpoint. After an injection is detected, even auto-approve hooks are ignored.

**Q:** Why not use OAuth for the MCP tokens?
**A:** Clients today just send a header, and scoped, expiring, revocable, hash-stored tokens that are re-validated on every request cover the need. Also they die with `logout_all`. OAuth 2.1 would add metadata, dynamic client registration and PKCE: a possible later step.

## 8. Try it yourself

Run the protocol, token and stdio-bridge tests (no database, no network):

```bash
npx jest test/unit/McpServerParts.test.ts test/unit/McpClientParts.test.ts
```

Observe: tests such as `are checked on every request: unknown, revoked, expired...` pass. Then read the test `keeps the credentials encrypted for one server, and they only decrypt for it` and change the server name used to decrypt: the decryption fails, which is what protects a copied value.

To try it with a real client: set `MODULES.mcp` to `true`, run `npm run migration:run`, start the app, create a token with `POST /mcp/tokens`, and put it in the `env` of the stdio configuration of section 3(e).

---
**Previous:** [Guardrails (OWASP LLM Top 10)](guardrails.md) · **Next:** [Prompts and evals](prompts-and-evals.md) · **Index:** [Documentation index](../README.md)
