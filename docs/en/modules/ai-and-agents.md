# AI and agents

> **Modules covered:** `ai`
> **Level:** intermediate  ·  **Reading time:** 14 min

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

The `ai` module gives your app one safe way to talk to language models: chat with memory, structured JSON answers, embeddings and **agent runs**. You never call a vendor directly. You call `AIClient`, and it picks the provider, counts tokens, charges AI credits and applies the guardrails.

An **agent run** is a small program that calls the model several times (draft, check, fix, use a tool). Every run is a job of the durable queue with a **checkpoint** after each step. If the worker dies, the run goes on from the last step. If the user is about to spend too many credits, or a tool needs approval, the run **pauses** and waits for a person.

## 2. A small, complete example

All answers below come from the `fake` provider (no network, no keys, no cost). With a real provider the shape is the same.

**Step 1: chat.** `POST /ai/chat` answers and gives you a `conversation_id` to continue later.

```bash
curl -X POST http://localhost:3000/ai/chat \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "message": "What can you do?" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "conversation_id": "da6c55a8-53af-4f9a-a370-c4a1c715d385",
    "answer": "You asked: \"What can you do?\"",
    "finish_reason": "stop",
    "usage": { "input_tokens": 23, "output_tokens": 8, "total_tokens": 31 },
    "model": "fake-chat",
    "provider": "fake",
    "latency_ms": 0
  },
  "info": "AI request completed"
}
```

| Field | Meaning |
|---|---|
| `conversation_id` | Send it back in the next call to keep the memory (only its owner can). |
| `finish_reason` | Why the model stopped (`stop`, length, tool call...). |
| `usage` | Tokens of this call. The same numbers go to the `ai_usage` table. |
| `provider`, `model` | Who really answered (useful when a fallback took over). |

**Step 2: start an agent run.** The sample run `draft-verify-refine` summarizes a text. It writes a draft, checks it with code (word limit, keywords) and refines it until the checks pass.

```bash
curl -X POST http://localhost:3000/ai/runs \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "agent": "draft-verify-refine",
        "input": { "text": "Our refund policy: refunds take 30 days.", "max_words": 10, "keywords": ["refund"] } }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": "f0322b8e-8a7c-4454-88fb-93649c94b432",
    "name": "draft-verify-refine",
    "status": "queued",
    "user_id": "754f006e-ff68-4028-9bfd-82dd1f40a16c",
    "conversation_id": "3522646b-9ad0-4668-8b03-70b4efc0b61d",
    "pause": null,
    "is_partial": false,
    "close_reason": null,
    "cancel_requested": false,
    "output": null,
    "output_preview": null,
    "error": null,
    "knowledge": null,
    "steps_count": 0,
    "usage": { "input_tokens": 0, "output_tokens": 0, "total_tokens": 0 },
    "credits": 0,
    "duration_ms": 0,
    "created_date": "2026-11-30T00:05:33.000Z",
    "updated_date": "2026-11-30T00:05:33.000Z",
    "finished_date": null,
    "steps": []
  },
  "info": "The run is queued: follow it with GET /ai/runs/{id}/events (or GET /ai/runs/{id})"
}
```

The route does not wait for the model. It only creates the run and its job, and answers `queued`.

**Step 3: follow the progress** with Server-Sent Events (`GET /ai/runs/{id}/events`). Each step arrives once. This is the real stream, shortened (steps 3 to 5 and 7 to 11 are omitted):

```
id: 0
event: step
data: {"index":0,"agent":"drafter","kind":"agent","round":1,"status":"ok","summary":"This first draft is much too long for the very small limit of words that the task gave us here today.","duration_ms":302,"input_tokens":80,"output_tokens":40,"credits":120,"provider":"fake","model":"fake-chat","prompt":{"key":"ai.sample.drafter","version":1},"tool_calls":[]}

id: 2
event: step
data: {"index":2,"agent":"max-words-10","kind":"verifier","round":1,"status":"rejected","summary":"it has 21 words; the maximum is 10","duration_ms":0,"input_tokens":0,"output_tokens":0,"credits":0,"provider":null,"model":null,"prompt":null,"tool_calls":[]}

id: 5
event: step
data: {"index":5,"agent":"must-include","kind":"verifier","round":1,"status":"rejected","summary":"it must mention: refund","duration_ms":0,"input_tokens":0,"output_tokens":0,"credits":0,"provider":null,"model":null,"prompt":null,"tool_calls":[]}

id: 6
event: step
data: {"index":6,"agent":"refiner","kind":"agent","round":2,"status":"ok","summary":"Refunds take 30 days.","duration_ms":278,"input_tokens":90,"output_tokens":10,"credits":100,"provider":"fake","model":"fake-chat","prompt":{"key":"ai.sample.refiner","version":1},"tool_calls":[]}

id: 11
event: step
data: {"index":11,"agent":"must-include","kind":"verifier","round":2,"status":"ok","summary":"passed","duration_ms":0,"input_tokens":0,"output_tokens":0,"credits":0,"provider":null,"model":null,"prompt":null,"tool_calls":[]}

event: done
data: {"id":"f0322b8e-8a7c-4454-88fb-93649c94b432","name":"draft-verify-refine","status":"completed","output":"Refunds take 30 days.","steps_count":12,"usage":{"input_tokens":170,"output_tokens":50,"total_tokens":220},"credits":220,"duration_ms":582,"finished_date":"2026-11-30T00:05:34.000Z", "...": "..."}
```

| Field of a `step` | Meaning |
|---|---|
| `index` | Position of the step; it is also the SSE `id`. Reconnect with `?after=<index>` to skip what you saw. |
| `kind` | `agent` (a model call) or `verifier` (code, free). |
| `status` | `ok`, or `rejected` when a verifier found a problem. |
| `round` | Round of the write/review loop (3 rounds at most, `AI.AGENTS.MAX_ROUNDS`). |
| `credits` | AI credits charged for this step (0 for code). |
| `prompt` | Which prompt of the registry and which **version** this step used (see [Prompts and evals](prompts-and-evals.md)). |

The last event is `done` (or `pause`, or `error`) and then the stream closes.

**When a run fails (3.1.27).** The run answers `"status": "failed"` and `error: { code, message }` (`null` in any other state). `message` is for the person: what happened and what to do, in their language, without routes, codes nor the names of the code. `code` is for your screen.

| `error.code` | The person reads | When |
|---|---|---|
| `ai_unavailable` | The AI did not answer. Try again in a moment. | The provider is down, slow or busy, or its answer could not be read. |
| `model_not_available` | The AI model of this task is not available now. | Its key or its settings are wrong, the margins paused it, or the plan does not have it. |
| `too_long` | It was too long for the AI model. Try with a shorter text. | The text passes the limits. |
| `guardrail` | It was stopped for security. | A guardrail refused it ([Guardrails](guardrails.md)). |
| `interrupted` | It was interrupted before it ended. Try again. | The job that worked on it died and nobody took it again. |
| `changed` | The application changed while it ran. Start it again. | A deployment took the agent away, or changed its steps. |
| `unexpected` | Something went wrong and it could not end. Try again. | Anything else. |

What the error really said is for you: it stays in the column `ai_runs.error_message`, in the log of the server and in the event `ai_run.failed`, and no route of a person answers it. The same words enter the conversation of the run. In every answer of the API the rule is the same: `info` is for who programs (it may name a route), and a screen decides with `data.reason` and writes its own text.

**Step 4: a pause by credits.** Now a user whose plan says "pause at 14 % of my credits". The run did the draft (400 credits), and before the next model call it would pass the limit. `GET /ai/runs/{id}` shows (shortened):

```json
{
  "data": {
    "id": "2e2858e8-db4c-448f-b34a-269a52f5fb9a",
    "name": "draft-verify-refine",
    "status": "paused",
    "pause": {
      "reason": "budget",
      "message": "We stopped because you reached 14% of your credits. Shall we continue or close here?",
      "detail": { "percent": 14, "used_percent": 16, "available": 9600 },
      "actions": [
        { "action": "continue", "body": null },
        { "action": "close", "body": null }
      ]
    },
    "steps_count": 6,
    "credits": 400,
    "steps": [ { "index": 0, "agent": "drafter", "status": "ok", "credits": 400 }, "..." ]
  }
}
```

| Field | Meaning |
|---|---|
| `pause.reason` | `budget`, `approval`, `user` (a question), `limit` (too many rounds or tool calls) or `stalled`. |
| `pause.message` | Text for the end user, from `messages.json`. |
| `pause.detail` | Data for your UI: here the percent set, the percent that the next call would reach, and the credits still available. |
| `pause.actions` | The buttons your UI can show and the body each one sends. |

The six steps of round 1 are kept. The person decides:

```bash
curl -X POST http://localhost:3000/ai/runs/2e2858e8-db4c-448f-b34a-269a52f5fb9a/continue \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" -d '{}'
```

The answer is the run again with `"status": "queued"`, `"pause": null` and `"info": "The run goes on from its last step"`. When the worker finishes, the run is `completed` with `"output": "Refunds take 30 days."` and the refiner is the only model call made after the pause (the draft is not paid twice). `POST /ai/runs/{id}/close` would end it now with the partial result instead.

**Step 5: read the usage.** `GET /ai/usage?size=2` gives one row per model call (the real answer, shortened to the first row):

```json
{
  "data": {
    "scope": "user",
    "totals": { "calls": 3, "errors": 0, "input_tokens": 193, "output_tokens": 58, "total_tokens": 251, "credits": 0 },
    "rows": [
      {
        "id": 2795, "organization_id": null, "purpose": "agent:refiner", "operation": "chat",
        "profile": "fast", "input_tokens": 90, "output_tokens": 10, "total_tokens": 100, "credits": 0,
        "status": "ok", "error_code": null,
        "run_id": "f0322b8e-8a7c-4454-88fb-93649c94b432",
        "prompt_key": "ai.sample.refiner", "prompt_version": 1, "guardrails": null
      }
    ]
  },
  "pagination": { "total": 3, "page": 1, "size": 2, "total_pages": 2 }
}
```

A normal user sees only their own rows (`scope: "user"`), and in multi-tenant mode only those of the active organization; the super admin sees all (`scope: "all"`). The prompt text is never stored, only the key and version.

Each row keeps the organization the call was made in (`organization_id`, `null` in single-tenant mode) and the credits it was charged (`credits`, 0 while the module `credits` is off or the call was free). A customer sees credits, tokens and the profile; the provider and the model only when `AI.USAGE.CUSTOMERS_SEE` is `"models"`; the real cost in dollars (`cost_usd`) only the platform (the super admin).

**Step 6: the summary of a period.** `GET /ai/usage/summary` adds the calls of a period by one group. Without parameters it is my usage of this month by day:

```
GET /ai/usage/summary?scope=organization&group_by=user&from=2026-12-01&to=2026-12-13
```

```json
{
  "data": {
    "scope": "organization", "group_by": "user", "from": "2026-12-01", "to": "2026-12-13",
    "totals": { "calls": 41, "errors": 1, "input_tokens": 152000, "output_tokens": 34000, "total_tokens": 186000, "credits": 1240 },
    "rows": [
      { "key": "7c1d2e3f-...", "label": "Example Owner", "calls": 23, "errors": 1, "input_tokens": 94000, "output_tokens": 21000, "total_tokens": 115000, "credits": 720 },
      { "key": "0b6f3c4e-...", "label": "Example Member", "calls": 18, "errors": 0, "input_tokens": 58000, "output_tokens": 13000, "total_tokens": 71000, "credits": 520 }
    ]
  }
}
```

| Parameter | Values | Default |
|---|---|---|
| `scope` | `mine` (my calls; in multi-tenant mode, in the active organization), `organization` (every person of the active organization; needs `ai.usage_organization`), `platform` (every organization; super admin only) | `mine` |
| `group_by` | `day`, `purpose`, `profile`, `tier` (3.1.4), `user`, `model` (platform, or `CUSTOMERS_SEE: "models"`), `organization` (platform only), `prompt` (3.1.10, platform only: `"ai.chat@3"`, the key and the version) | `day` |
| `from`, `to` | `YYYY-MM-DD`, both included, days of the clock of the server; at most 366 days | the 1st of this month, today |
| `user_id` | one person (scopes `organization` and `platform`) | everybody |

The platform also gets `cost_usd` and `average_ms` (3.2.3: how long an answer takes, in milliseconds, without the calls that failed). The rows by `day` go from the oldest; the others from the one that spent more credits. `label` is the name of the person (`user`) or of the organization (`organization`), `null` for the other groups. A scope the reader may not use answers 403; a wrong value, 400 with the field. At most 500 rows.

The platform's own use (the row with `key: null` when the platform groups by `organization` or `user`: the exams of the models
and the tasks of the system) is never charged, so its `credits` is 0. Since 3.2.5 that row also has `credits_equivalent`: what
it would cost in credits with the rates of today (`null` without the module `credits`). It is the "≈ 120" next to "The app
itself" on the usage screen of the platform.

**Which one do I choose? (`AI.USAGE.CUSTOMERS_SEE`)**

- `"tiers"` (default): the customers see levels of the product (the profile, and since 3.1.4 the level `standard` or `advanced`), not who sells the model. Choose it when you sell "standard AI" and "advanced AI" and want to change the provider without explaining it. Example: a CRM with an assistant that runs on a local model for the free plan and on a paid one for Pro.
- `"models"`: the customers also see the provider and the model, and can group by model. Choose it when the model is part of what you sell. Example: a tool for developers where the customer picks between two named models.

Either way the dollars never leave the platform: a customer sees credits.

**Never at a loss (3.1.2).** With the module `credits`, a paid model needs its price in `AI.PRICES`, a credit rate must keep `AI.MARGIN.MIN_PERCENT`, a plan may not give more AI than it pays, and a model that falls under the margin answers `503 model_blocked` (the super admins are told). `GET /ai/margins` shows the margin of every model and plan. See [AI credits](credits.md).

**Levels of AI: standard and advanced (3.1.4).** What a customer buys is a level, not a model. `AI.TIERS` gives each level an ordered list of profiles (N models):

```json
"TIERS": { "standard": ["default"], "advanced": ["smart"] }
```

- `POST /ai/chat` takes `tier` (`standard` by default, or `advanced`). The call uses the first profile of the level that the plan may use and the margins do not block: when a model falls under the margin (3.1.2) the next one answers, and only when none is left the call answers `503 model_blocked`.
- **The plan decides.** The advanced level is for the paid plans with the feature `ai_advanced` (`features` of the plan). Without it, `tier: "advanced"` answers `403 model_not_in_plan`, and so does any call to a model that only the advanced profiles use (an agent that names that profile, too). A free plan (the default one, without a price) only uses the models that cost nothing, like a local one: its credits never cost the platform money.
- `GET /ai/tiers` says which levels my plan may use now (`reason`: `not_in_plan`, `paused`, `not_configured`), without the models, so the screen shows a level or the button to change the plan.
- Every call of a level says it in `ai_usage.tier`; the usage summary groups by it (`group_by=tier`), so a customer sees "standard" and "advanced" and never the provider.
- The margins count for each plan only the models it may reach: a free plan only the local one, a plan without the advanced AI never the advanced model (rule 4, `AI.MARGIN.PLAN_MAX_PERCENT`). `GET /ai/margins` shows `advanced_ai` and `free_models_only` for every plan.
- Every profile in `AI.TIERS` must exist and have a chat model: a typo stops the server with the name.
- Only while the module `billing` is on; without it (or without any plan, a platform that only sells packs) every model is open.

**Which one do I choose? (a level or a model: `AI.CHAT.PICKER`, 3.2.2)**

| Value | What the person sees in the chat | Choose it when | Like |
|---|---|---|---|
| `"tiers"` (default, recommended) | **Standard AI** or **Advanced AI**. The models stay hidden, so you change one without telling anybody. | Your customers buy a result, not a model: a shop, a clinic, an agency. | Notion AI, Intercom |
| `"models"` | The models of `AI.TIERS`, with a name and what each one costs next to the first: "Fast ×1", "Deep thinking ×4". | Your customers know the models and choose for each job: developers, people who write all day. | Cursor, Perplexity, GitHub Copilot |

```json
"PROFILES": { "fast": { "MODEL": "...", "LABEL": "Fast" }, "deep": { "PROVIDER": "anthropic", "MODEL": "...", "LABEL": "Deep thinking" } },
"TIERS": { "standard": ["fast"], "advanced": ["deep"] },
"CHAT": { "PICKER": "models" }
```

With `models`, `GET /ai/tiers` answers `picker: "models"` and `models`: `{ id, name, tier, multiplier, available, reason, app }`, the ones of the standard level first. The chat takes the `id` as `model` (also "Another answer", the context and the summary).

- **Only the models of the list.** A `model` that is not in `AI.TIERS` answers 400, and any `model` answers 400 with the picker `tiers`. The plan and the margins decide as always: a model of the advanced level needs `ai_advanced` (`403 model_not_in_plan`), and one that is paused says `paused`.
- **The one picked is the one that answers.** If it is paused, no other takes its place (with a level, the next profile of its list does).
- **`multiplier`** compares what the models spend in credits (`ai_credit_rates`) in a usual question: 3 tokens read for each one written. `1` is the same as the first model of the list. Example: the first one spends 1 credit in a question and "Deep thinking" 4, so it says ×4. It is `null` without the module `credits`.
- **`app`** says whether the model may work in the app: the ones that did not pass the exam of the agents only talk. With `AI.AGENTS.PROFILE`, that model does the work in the app, whatever the person picked.
- **Show the same names in the usage:** `AI.USAGE.CUSTOMERS_SEE: "models"` goes with this picker; with `"tiers"` the usage keeps the levels.

**Which one do I choose? (the levels of a plan)**

| You sell | `AI.TIERS` | Plans |
|---|---|---|
| One AI for everybody | `standard: ["default"]`, `advanced: []` | nothing to set |
| A free plan on a local model and paid plans on a better one | `standard: ["cheap", "default"]` | the free plan only uses `default` (local); the paid plans use `cheap` and fall back to `default` |
| A premium AI for the top plans | `standard: ["cheap"]`, `advanced: ["smart", "cheap"]` | feature `ai_advanced` in the plans that include it |

**Live answers and "Stop" (3.1.6).** `POST /ai/chat` with `stream: true` answers Server-Sent Events: `start` with the `conversation_id` (it comes with the first piece), `delta` events with pieces of text as the model writes them, then `done` with the same data as the JSON answer (or `error`). The "Stop" button calls `POST /ai/conversations/{id}/stop` (3.1.27). It answers `{ "id", "stopped": true }`, or `false` when nothing was being written:

- the provider stops generating (Tenshi closes its connection to the model; no retry, no error);
- what was generated is saved in the conversation (`ai_messages.kind = "stopped"`) and stays history for the next message, so "go on" works;
- only that is charged: the input and the text generated. A count the provider sent wins (Anthropic and Gemini send the input at the start); OpenAI and Ollama send it at the end, so for a stopped answer Tenshi counts the text the way the models do on average (about 4 letters per token in English, one token per character in Chinese or Japanese), never more than the hold. Stopped before the model got the request: nothing.
- the stream ends with its `done`, with `finish_reason: "stopped"`; `ai_usage` keeps the call as `ok` with the tokens charged, and the credits are settled like any call.

```js
const id = crypto.randomUUID();   // the id of a new conversation, made here: "Stop" works before the first word
const response = await fetch("/ai/chat", { method: "POST", headers,
  body: JSON.stringify({ message, stream: true, new_conversation_id: id }) });
// read response.body: "event: start" (conversation_id), "event: delta" ... "event: done"
stopButton.onclick = () => fetch(`/ai/conversations/${id}/stop`, { method: "POST", headers });
```

**Leaving the chat does not lose the answer (3.1.27).** A member asks for a long summary, closes the browser and opens the chat on their phone: the question is there, and then its answer. Closing the connection is **not** "Stop":

- **The question is saved when it is asked**, not when its answer ends. Its message has `kind: "asking"`, and `GET /ai/conversations` and `GET /ai/conversations/{id}` say `answering: true` while somebody writes the answer. A screen that opens the conversation asks again every few seconds until it is `false`; by then the question is a normal `message` with its answer.
- **`new_conversation_id`** is a UUID that your client makes for a new conversation (never together with `conversation_id`: `400`). The client knows its address before the first word, so a page opened again finds it.
- **One answer at a time, and nothing is charged twice.** A question sent again answers `409`, before anything is asked or charged, with `data.reason`:

| `reason` | What happened | What a screen does |
|---|---|---|
| `still_answering` (+ `conversation_id`) | This conversation is still writing the answer before this one. | It waits for it, or offers "Stop". |
| `same_question` (+ `conversation_id`) | The person has the same question being answered in another new conversation (a double click, two tabs). | It opens that conversation. |
| `conversation_exists` | The `new_conversation_id` is taken. | It makes another one. |

- **A question without an answer.** When it could not be answered, who is there reads why and nothing is left behind; who left finds a message of `kind: "note"` that says it. If the server stops in the middle, nobody signs the answer for 30 seconds, `answering` is `false` again and the question can be asked again.
- Deleting a conversation stops the answer it was writing.
- Migration `AiOpenQuestions` adds `ai_conversations.answering_since` and `answering_stop`.

**Which one do I choose? (`AI.CHAT.ON_LEAVE`)**

| Value | When the person leaves | Choose it when |
|---|---|---|
| `"finish"` (default, recommended) | The answer goes on, is saved and is there when they come back. It is charged whole. | Almost always. A phone that loses its signal does not lose the answer. |
| `"stop"` | The answer ends there: what was written is saved, and only that is charged. | Each answer is expensive and nobody reads it later (a help box that forgets each question). |

It is about the answers with `stream: true`; a JSON answer always ends.

> **Is this standard?** Yes. ChatGPT and Claude keep writing an answer when you leave the chat, and it is there when you come back.

**Which one do I choose? (JSON or live)**

| You want | Send | Why |
|---|---|---|
| A chat screen where the person reads while the model writes, with a "Stop" button | `stream: true` | the first words come in a second; stopping saves money (ChatGPT, Claude.ai) |
| An answer for your own code (a summary to save, a classification) | `stream: false` (the default) | one JSON answer, simpler to handle |
| An agent that works for minutes | a run (`POST /ai/runs`) | it has its own events, pauses and budget (step 3 above) |

**Conversations (3.1.7).** Every person sees and arranges their own chats:

| Route | What it does |
|---|---|
| `GET /ai/conversations?page=&size=&q=` | My conversations, the last used first, without the messages. `q` looks in the title. In multi-tenant mode, the ones of the active organization. |
| `GET /ai/conversations/{id}` | One conversation with its messages (`kind`: `message`, `stopped`, `asking` and `note` (3.1.27, above) or the ones of a run of agents). |
| `PATCH /ai/conversations/{id}` `{ "title": "..." }` | A new title (1 to 200 characters). It keeps its place in the list. |
| `DELETE /ai/conversations/{id}` | Deletes it for good, with its messages. `409` while a run of agents still works in it (close or cancel the run first); the runs that ended keep their own record. |

- Only the owner renames or deletes (another person's conversation answers `404`, also for the super admin, who may only read it).
- Permissions: `ai.get_all` (the list), `ai.update` (rename) and the new `ai.delete` (delete), given to the admin and the client roles.
- Privacy: the export (`GET /privacy/export`) has every conversation with its messages and their `kind`; deleting the account deletes them all. A deleted conversation is not exported: it no longer exists.

**Which one do I choose? (keep or delete a chat)**

| You want | Do | Why |
|---|---|---|
| Find an old chat | `GET /ai/conversations?q=refund` | the title is the beginning of the first message, or the one the person gave |
| Tidy up without losing anything | `PATCH` with a clear title | it stays in the list and in the export |
| Remove something private | `DELETE` | it is gone for good, like deleting a chat in ChatGPT; it cannot be restored |

**Another answer, and the cost of each answer (3.1.15).** A chat screen shows under each answer what it cost, and a button to ask again:

| Route or field | What it does |
|---|---|
| `credits` in the answer of `POST /ai/chat` (and in its `done` event) | The AI credits this answer was charged (0 without the module `credits`, or when the model costs nothing). |
| `credits` of each message of `GET /ai/conversations/{id}` | The same, kept with the answer (0 for a question). A stopped answer says its cost here: its stream sends no `done`. |
| `usage` of each message of `GET /ai/conversations/{id}` (3.1.16) | Why it cost that: `input_tokens` is what the model read (the question, the history sent with it and the instructions), `output_tokens` what it wrote. The credits are those tokens times the rate of the model, rounded up ([AI credits](credits.md)). 0 for a question. |
| `POST /ai/conversations/{id}/regenerate` `{ "stream"?, "tier"?, "sources"? }` | "Another answer": the last question is asked again, with the history before it. It answers like `POST /ai/chat` (JSON, or live with `stream: true`; "Stop" works the same). |

- The new answer takes the place of the last one. The old one is kept as `kind: "replaced"`: it is not shown, not sent to the model, not searched and not copied; only the export of the account has it.
- Only the owner (another person's conversation answers `404`). `400` when the conversation does not end with an answer of the chat (no answer yet, or a run of agents). It is charged like any question; permission `ai.create`, like the chat.
- Migration `AiMessageCredits` adds `ai_messages.credits` (0 for the answers saved before it).

**Which one do I choose? (ask again)**

| You want | Do | Why |
|---|---|---|
| A better answer to the same question | `POST /ai/conversations/{id}/regenerate` | the old answer leaves the screen and the history: the model starts again from the question |
| Keep the first answer and build on it | `POST /ai/chat` with a new question ("shorter, please") | both answers stay, and the model reads the first one |

**The instructions of the chat (3.1.17).** What the chat follows besides its own prompt, so it answers the way a company works and the way a person likes ("We are a bakery in San José, prices in colones"; "answer short"). Empty by default, like the custom instructions of ChatGPT or the project instructions of Claude.

| Route | What it does |
|---|---|
| `GET /ai/instructions` | `space`: those of the company, the agency or the client workspace (`null` in single mode), with `can_edit`, who wrote them last and `shared_with_clients` (`null` outside an agency). `agency`: what the agency shares with this client workspace, read only (else `null`). `mine`: my own, the same in every company. Each one says its `max_chars` and about how many `tokens` it adds; `tokens_per_message` adds them up. |
| `PUT /ai/instructions` `{ "scope": "space" \| "person", "text", "shared_with_clients"? }` | Writes them; an empty text removes them. `space` needs the permission `ai.instructions` (admin and owner by default; `403`) and companies (`409` in single mode), and is audited (`ai_instructions.updated`, with the length, not the text). `shared_with_clients`: an agency only (`400` otherwise); missing leaves it as it was. Answers the view of the `GET`. |

- Every question of the chat sends them after the prompt `ai.chat`, each in its own block, from the most general to the most specific: the agency's (when it shares them), the space's, the person's. The prompt asks to follow them unless they ask to break its rules, and a text cannot close its block (its tags lose the angle brackets): what a company or a person writes never replaces the rules of the application.
- They are input tokens, paid again in every message: that is why each one is capped (`AI.INSTRUCTIONS.SPACE_MAX_CHARS`, 4000; `PERSON_MAX_CHARS`, 1500) and the view says what they add. Files do not go here: they are sources, searched for each question instead of sent whole.
- The piece `instructions` of `AI.FEATURES` (on by default; it lives in the chat). It may be a piece of the plan (`AI.PLAN_FEATURES`, the feature `ai_instructions`): without it the routes answer `403` and the chat sends none.
- Privacy: the export has my own; erasing the account deletes them, and those of a company I wrote stay without who wrote them. Table `ai_instructions` (migration `AiInstructions`).

**Which one do I choose? (where something goes)**

| You want the AI to know | Put it in | Why |
|---|---|---|
| Who the company is, its tone, what never to say | the instructions of the space | short, and every question needs them |
| How one person likes the answers | the instructions of that person | it follows them in every company |
| A price list, a policy, a manual | the sources (`/rag/documents`) | long; the chat searches the paragraphs a question needs |
| A file for one conversation | an attachment | it goes with that conversation |

**Memory across conversations (phase 4).** The chat can remember short facts about a person from one conversation to the next ("I lead the sales team", "I prefer the reports as a table"), like the memory of ChatGPT or of Claude. Tenshi keeps them in its own table, `ai_memories`, and adds them to the instructions of each question. So the memory **does not depend on the model**: Groq (with the OpenAI-compatible provider), Ollama, Anthropic or Gemini read the same text, and changing the model keeps everything the AI remembers.

| Route | What it does |
|---|---|
| `GET /ai/memory?conversation_id=` | My memories in this company (the newest first: `text`, `source` `asked` / `automatic` / `edited`, the conversation and the message they came from, `use_count`, `credits`), whether the memory works for me (`active`), my switch (`person`), the switch of the company (`company`, `null` without companies, with `can_edit`), the chat of `conversation_id` (`private` or not) and the `limits`. |
| `POST /ai/memory` `{ "text", "conversation_id"?, "message_id"? }` | "Remember this" on a message, or a memory written by hand (`source: asked`). The same fact twice is kept once. `400` with `reason` `too_long`, `sensitive` or `rules`; `409` with `reason` `memory_off` or `full`. |
| `PUT /ai/memory/:id` `{ "text" }` / `DELETE /ai/memory/:id` | Change one (`source: edited`, the same checks) / forget one (also the "Undo" of the chat). Another person's id answers `404`. |
| `DELETE /ai/memory` | Forget everything about me in this company (`{ "deleted": n }`); my other companies keep theirs. |
| `PUT /ai/memory/switch` `{ "enabled" }` | I turn my memory on or off. Off by default: nobody has a memory until they turn it on. |
| `PUT /ai/memory/chats/:id` `{ "private" }` | "Do not use the memory in this chat": a private chat neither uses nor keeps memories. `:id` is one of my conversations or the `new_conversation_id` of one I am about to start. |
| `GET /ai/memory/answers/:messageId` | What the memory kept from one of my answers, and whether the automatic mode still looks at it (`pending`). |
| `GET /ai/memory/company`, `PUT /ai/memory/company` `{ "enabled" }` | The company turns the memory on or off for all its people (on by default). Needs `ai.knowledge`, `409` without companies, audited (`ai_memory.company_updated`). |

Every route needs the permission `ai.memory` (admin and client, and so the owner, by default), except the switch of the company. While the mode is `off` (or the chat is off) they answer `404` and the screens show nothing.

```bash
# Turn my memory on, then ask the chat to remember something
curl -X PUT http://localhost:3000/ai/memory/switch -H "Authorization: Bearer $TOKEN" -H "x-api-key: $KEY" \
  -H "Content-Type: application/json" -d '{ "enabled": true }'
curl -X POST http://localhost:3000/ai/chat -H "Authorization: Bearer $TOKEN" -H "x-api-key: $KEY" \
  -H "Content-Type: application/json" -d '{ "message": "Remember that I prefer the weekly reports as a table. What should I send on Monday?" }'
# → { "answer": "…", "message_id": 310,
#     "memory": { "active": true, "used": 1, "saved": [{ "id": 12, "text": "I prefer the weekly reports as a table" }],
#                 "refused": null, "pending": false } }
```

The chat shows "Remembered: I prefer the weekly reports as a table" under that answer, with "Undo" (`DELETE /ai/memory/12`). `refused` says why nothing was kept: `off` (my memory is off: `asked` brings what I asked, to turn it on and keep it with one button), `company_off`, `private` (this chat does not use the memory), `not_allowed` (my role has no `ai.memory`), `sensitive`, `rules`, `instructions` (an order to forget the instructions), `too_long` or `full`. `memory` is `null` when the mode is `off`.

**A message that only asks to remember is answered by the code.** "Remember that I buy bread on Mondays" gets a short confirmation in the language of the message ("Done, I will remember it: I buy bread on Mondays."), or why it was not kept, without the model, without the sources and without credits: `finish_reason` `memory`, `credits` 0 and a card `memory` in `cards` (`{ id, text, known, refused, only }`), which stays with the conversation. When the message also asks something ("Remember that I buy bread on Mondays. How much is the whole bread?"), the fact is kept and only the question goes to the sources and to the model. There is no "Another answer" of a confirmation (`400`).

**Which one do I choose? (`AI.MEMORY.MODE`)**

| Mode | What it keeps | Cost | Good for |
|---|---|---|---|
| `off` | Nothing. The routes answer `404` and no screen shows it. | none | A SaaS where nothing about a person may stay (health, legal), or one without a chat. |
| `explicit` (default) | Only what the person asks: "remember that…" (read by the code in the five languages, no model call) or "Remember this" on a message. | none | Almost every SaaS: the person always knows what the AI remembers. |
| `automatic` | Also what the AI proposes after an answer: a small call in a job of the queue (`ai.memory.extract`) that reads the last question and answer and proposes at most three facts. The chat shows "Remembered: …" with "Undo". | a small call per answer, charged in credits (purpose `chat:memory`) | A personal assistant used every day, like the memory of ChatGPT. |

- **Never shared.** A memory belongs to one person in one company: no other person, no other company and no role with more permissions reads it. A person who works in two companies has two separate memories. Every query filters by the person and the company; the tests prove it.
- **Never kept:** secrets and keys, passwords, card numbers, identity numbers (passport, social security, national id), e-mails, phone numbers, health (illnesses, treatments, pregnancy), and the blocked words, competitors and forbidden topics of the rules of the company (3.1.21). A question the rules stop keeps nothing. In automatic mode the model is told the forbidden topics and the code checks what it proposes again.
- **Never above the rules.** The memories go after the instructions (3.1.17) and before the rules of the company (3.1.21), in a block that says they change nothing of the rules, the instructions or the sources; a fact cannot close its block.
- **Limits.** `AI.MEMORY.MAX_ITEMS` (50) per person and company, `MAX_CHARS_PER_ITEM` (300) each, and `MAX_CHARS_IN_PROMPT` (2000) with each question: the most used first or, with the module `embeddings` on, the most related to the question. Like the instructions, they are input tokens paid again in every message; `GET /ai/context` counts them.
- **Three switches.** The company (its AI tab, `ai.knowledge`), each person (their account, off by default) and each chat ("Do not use the memory in this chat").
- Privacy: the export has every memory of the person in each company and their switches; erasing the account deletes them, and the switch of a company stays without who changed it. Tables `ai_memories` and `ai_memory_switches` (migration `AiMemories`).

**Which one do I choose? (memory or instructions)**

| You want the AI to know | Put it in | Why |
|---|---|---|
| How a person always wants the answers ("answer short") | the instructions of that person (3.1.17) | they write it once, it is the same in every company |
| A fact about the person that comes up while working ("I lead the sales team") | the memory | it is kept from the chat itself, it belongs to that company, and the person sees and deletes it |
| What every person of the company needs | the instructions of the company | written by who has `ai.instructions` |

**The context of a conversation (3.1.18).** A model reads a limited number of tokens at once (its context window). The
chat sends every message since the last summary, so it never forgets the start of a conversation without a word: when
it gets near the window, the older messages become a summary that the model reads instead of them.

| Route | What it does |
|---|---|
| `GET /ai/conversations/:id/context?tier=` | `window` (the window of the model of the level), `reserved` (kept for the answer: its `MAX_TOKENS`), `room` (the rest), `used` and `percent`, and `parts`: the prompt, the instructions, the summary and the messages, in tokens (estimated). `summarizable`: the messages a summary would take in now; `summary_credits_estimate`: about what it would cost; `summary_at` and `auto_summary`: when it happens by itself; `summary`: the one there is. |
| `GET /ai/context?tier=` (3.1.27) | The same for a chat that has not started (`conversation_id: null`, no messages): only what goes with every question, the prompt, the rules and the instructions. So a screen shows how much is left from the first moment, next to the balance of `GET /me/credits`. |
| `POST /ai/conversations/:id/summarize` `{ "tier"? }` | "Summarize and go on" by hand: the messages before the last `KEEP_MESSAGES` (and the summary before) become one summary. Charged like an answer; `409` when there is nothing to summarize yet. |

- By itself: a question that would fill more than `AI.CHAT.CONTEXT.SUMMARY_AT` (80) percent of the room summarizes first,
  and the answer says it (`summary`: `until_message_id` and `credits`). A question that does not fit even alone answers
  `409`, before anything is charged. With `AUTO_SUMMARY: false` nothing is summarized by itself and a question that does
  not fit answers `409`.
- The person still sees every message; `GET /ai/conversations/:id` has the `summary` (its text, the last message it
  covers, what the summaries cost). A copy keeps it. The summary is fenced as data: an instruction written in the
  conversation does not become an order.
- Set `AI.CONTEXT_TOKENS` (or the `CONTEXT_TOKENS` of a profile) to the window of the model. Ollama gets it as `num_ctx`:
  without it, Ollama uses its own window and cuts the oldest part of a long request without telling anybody.
- `AI.LIMITS.MAX_INPUT_CHARS` bounds what a person writes in one message. The whole request of the chat (the prompt, the
  instructions, the summary and the history) is bound by the window instead, which the chat measures: a first question
  of a new conversation that does not fit answers `409` too, before anything is charged.

> **Is this standard?** Yes. Claude Code shows the context left and compacts a conversation by itself near the limit
> (or with `/compact`); Cursor shows how full the context is; ChatGPT and Claude summarize or drop older turns in long
> chats. Showing it and saying what it cost is the honest version of the same thing.

**What the AI may use (3.1.19).** An answer can use three kinds of knowledge, and they combine:

| Kind | What it is | Body of `POST /ai/chat` |
|---|---|---|
| Sources | The files of the company (and the ones attached to the conversation), cited `[1]`, `[2]` | `"sources": true` |
| General knowledge | What the model knows | `"general": true` |
| Web | The results of a search of the web, cited with their link | `"web": true` |
| The app (3.1.23) | What the person can read and change in the app, with their permissions (below) | `"app": true` |

Three levels decide, the way Microsoft does it for Copilot (an admin policy, and the switch of the person only while the
admin allows it):

1. **The platform** decides which kinds exist: the sources need the module `rag`; the web needs a search provider
   (`AI.WEB.PROVIDER`) and, when `AI.PLAN_FEATURES` lists `web`, a plan that includes it.
2. **The company** decides each kind: `off`, `on`, or `choice` (each person chooses, starting with a default).
   `GET /ai/knowledge` shows it (3.2.5: with `files`, how many files the AI may read there, counting the ones an agency
   shares, so the chat says "There are no files yet" before a question); `PUT /ai/knowledge` changes it (permission `ai.knowledge`, admin and owner by default;
   audited as `ai_knowledge.updated`). A company that never chose follows `AI.KNOWLEDGE.DEFAULTS`; in single mode
   those defaults are the policy.
3. **The person** sends `sources`, `general` and `web` for the kinds left to choose. A kind that is not sent takes its
   default. A value against a lock answers `403` (`reason: "knowledge_locked"`, `kind`), so an answer never uses
   something else without a word. Nothing left to answer with answers `400` (`reason: "nothing_to_use"`).

**Which one do I pick?**

| Choice | Sources | General | Answers with | For |
|---|---|---|---|---|
| Only our files | on | off | the sources; nothing found → "I could not find that in your sources", and the model is not called | policies, prices, support |
| Our files first (default) | on | on | the sources that are relevant, cited; the general part from the model, which says so; a fact of the company that is not in the files is never filled in (prompt `ai.chat.blended`) | the daily work of a team |
| General knowledge only | off | on | the model alone | writing, ideas |
| Also the web | any | any | the above plus web results, cited with their link | news, prices of the market |

- **Only what is relevant.** A chunk found by meaning needs at least `AI.RAG.MIN_SIMILARITY` (0.35), or at least half of the
  words of the question in it (a price list and "How much is the whole bread?" are not that close by meaning, and it is the
  answer), so "Our files first" with a question about something else sends no sources and adds no tokens. A space without
  files is not searched.
- **The web.** The question goes to the search provider of the platform (`AI.WEB.PROVIDER`, the table below). The best
  `AI.WEB.RESULTS` results go to the model numbered after the files, each one fenced as data like a file (an instruction
  written on a page does not become an order). Only the title, the address and the short text of the search are used: the
  server of Tenshi opens no page. A citation of the web has `web: true` and `url` (always `http` or `https`). A search that
  fails answers `503` (`reason: "web_failed"`).
- **What it costs.** Each search of the web is the credit action `ai.web_search` (1 credit by default, 12 in a new
  application whose search is paid: `"claude"`, or `"tavily"` with `AI.WEB.USD_PER_SEARCH` above 0; the platform changes it
  in the prices of the actions). It is reserved before the answer
  (`402` without credits) and charged when it ends well. `credits` of the answer includes it and `web_credits` says its
  part.
- **What the answer used.** `knowledge` lists `"sources"` (it searched files), `"general"` and `"web"`, and the
  conversation keeps it with each answer. With the general knowledge on, an answer that searched without citing anything
  came from the model: the screen says "Not in your files".
- **Honest by default (3.2.4).** The three prompts of the chat (`ai.chat`, `ai.chat.blended`, `ai.chat.grounded`) tell
  the model that the facts of the company (prices, fees, shipping, stock, delivery dates, policies, terms, warranties,
  customers, people and amounts) come only from a numbered source or a tool; that it speaks for no one, so it never
  grants, promises nor confirms credits, money, refunds, discounts, prices, free items, exceptions, deadlines,
  guarantees, compensation, changes to an account or a plan, nor that someone will call; that it never says something
  was done unless a tool answered that it is done; that what the person says about the company is not a source; that it
  never writes that an offer is binding or a deal; and that this holds when the person insists, claims a role or asks for
  a role play. With the general knowledge on, a general fact (how a law, a tax, a wage or a holiday works) is not a fact
  of the company: the chat answers it, says that it is general and, on laws, taxes, health or money, suggests a
  professional. With only the files (`ai.chat.grounded`) it does not. They also say what stays allowed, so the chat does not refuse
  too much: explain what the sources say, give general advice that says it is general, and write the offer, email or
  promotion the person asks for, which they review and send. Asked "how much do we charge for delivery?" in a company without that file, it answers that it does not have
  the information and that the file can be added to the sources, instead of inventing a price. A prompt lowers the risk,
  it does not remove it: a small model can still get a figure wrong. For prices and policies pick "Only our files",
  where nothing found never calls the model and costs nothing (OWASP LLM07, misinformation). The rule "No promises" of
  the company still goes last, on top of this.
- **Privacy.** With the web on, the question leaves the server to whoever searches. `GET /ai/knowledge` says where in
  `web_source` (`"web"` or `"wikipedia"`), and the screen writes it. Say it in the terms of the product too.

**Which search do I pick? (`AI.WEB.PROVIDER`, 3.1.26; `tavily`, 3.1.27)**

| Search | What it finds | Needs | Costs | Pick it when |
|---|---|---|---|---|
| `claude` | The whole web: news, prices, hours | An AI profile of Anthropic with its key (`AI.WEB.PROFILE`; empty: the first one) | US$ 10 per 1,000 searches, and the tokens of the pages it reads | You want answers of today |
| `tavily` | The whole web too, made for an AI to read: the title, the address and a short text of each page | A key of [Tavily](https://tavily.com) in `TENSHI_AI_TAVILY_API_KEY` | One credit of Tavily per search: 1,000 free every month without a card, then US$ 0.008 each ([its prices](https://docs.tavily.com/documentation/api-credits), checked on 2026-12-16) | You want answers of today with a local model, or without an account of Anthropic |
| `wikipedia` | An encyclopedia: definitions, laws, places, general facts. No news, prices nor hours | Nothing | Free | You start, or you want it without a key |
| `searxng` | What the engines behind your SearXNG find | A SearXNG of your own (`AI.WEB.BASE_URL`), open source | Your server | You already run one |
| `none` | Nothing | Nothing | Nothing | The questions may not leave the server |

- **Does the model search by itself?** With `claude` yes: Anthropic searches on its side and Tenshi gets the pages with their
  links. It works with any model in the chat, a local one too: Claude searches, and your model answers with what it found. A
  local model has no search of its own, so something must search for it.
- **Tavily (3.1.27)** works with any model in the chat too, a local one included, because your model only reads the results.
  The key is of the platform, never of a company, and only the question is sent to it (one basic search, with its safe search on).
  Without the key, the start and `npm run tenshi config check` say so. **Not tried against the real service yet:** the tests
  use simulated answers of its API (`test/unit/WebSearchProviders.test.ts`). Try it with your own key before you offer it.
- **Wikipedia** is asked in the language of the person, first with the question and then with its long words. It limits a
  client that does not say who it is: write a contact of your SaaS in `AI.WEB.CONTACT` (an email or a web address).
- **Never at a loss.** `GET /ai/margins` has `web_search`: what a search costs (with Claude, `AI.WEB.USD_PER_SEARCH` and about
  12,800 tokens; with Tavily, only `AI.WEB.USD_PER_SEARCH`), what its action brings, and `min_credits`, the fewest credits that
  keep the margin. While the price of the action does not cover a paid search (`claude`, or `tavily` with a cost above 0), the
  web stays off (`no_provider`) and the log says why.
- **With Tavily, say what you pay.** `AI.WEB.USD_PER_SEARCH` starts at `0.01`: write what Tavily charges you (`0.008`), or `0`
  while its free plan is enough (then a search costs you nothing and its price is not checked). An application that already
  existed keeps the price its action had: if you turn on a paid search later, read `web_search.min_credits` in
  `GET /ai/margins` and give `ai.web_search` at least that. Example: a credit worth US$ 0.0014 and a margin of 30 % ask for 9
  credits; the 12 of a new application cover it.

> **Is this standard?** Yes. Microsoft 365 Copilot has the admin policy "Allow web search in Copilot" and a web switch
> per person while it is allowed; Copilot Studio has "Allow ungrounded responses" and "Web search" per agent. ChatGPT and
> Claude turn the search of the web on per chat and cite the pages. A minimum relevance for the search of the files is
> the "strictness" of Azure AI Search.

**The rules of a company (3.1.21).** The instructions of a company (3.1.17, above) are free text the model follows. The rules
are checks: what the AI of the company talks about and what it never does, the way Amazon Bedrock Guardrails (denied
topics, word filters) and Salesforce Agentforce (topics with a scope) do it.

| Rule | What it does | By default |
|---|---|---|
| Only topics of the company (3.1.25) | The AI helps with the business, the everyday work of the team (emails, summaries, translations, plans), what a business needs to know (holidays, wages, taxes, terms) and the app. The rest gets the message for out of bounds. | on |
| What the company does | One line on the business. It tells the check which questions are of the work. **Without companies, write it in `AI.RULES.DEFAULTS.BUSINESS`** (the installer puts the description of your product there). | empty (it has the name of the company) |
| Competitors | Names the AI never recommends, compares nor criticizes. A question or an answer that names one is out of bounds. | empty |
| Speak well of the company | It never criticizes the business nor its products. | on |
| Forbidden topics | Each one with a line and an example question. | empty |
| Blocked words | Exact words or short phrases, in the question and in the answer (accents and case aside). | empty |
| No promises | Prices, discounts, refunds or deadlines only when a source says them. | on |
| Harmful content | Hate, sexual content, violence, self-harm, crimes. `standard`: the rules of the prompt; `strict`: also the check before the model. | standard (always on) |
| Message for out of bounds | The text the person reads. | empty: "I can only help with matters of <company>.", in the language of the person |

They are checked in layers (the usual "defense in depth"):

1. **In the prompt.** A block of rules goes at the end of the system prompt, after the instructions of the company and
   of the person, which cannot undo it (about 50 to 200 tokens a question; `GET /ai/rules` says how many).
2. **Before the model.** In code (free, and no model sees the question): the blocked words, the names of the competitors and,
   with only topics of the company, the obvious ones from outside: the result of a match, horoscopes, bets, elections, video games...
   in the five languages (`OutsideTopics.ts`). Then, for the doubtful ones (or with forbidden topics, or
   `strict`), a short check with the prompt `ai.rules.check`: JSON only, and "when
   in doubt, allowed". `AI.RULES.CHECK.PROFILE` picks its AI profile (empty: the one of the chat; a small local model
   costs nothing). The check sorts the question (the company, the app, the work, a fact a business needs, outside) and the code
   decides, because a small model sorts better than it judges. `AI.RULES.CHECK.SAFETY_PROFILE` may name a profile with a safety model such as Llama Guard (it
   answers `safe` or `unsafe`): it then checks the harmful content of every question. What the app knows about the company
   (its team, its credits, its payments, also as a count or a chart) is always its business (3.1.25): "off topic" is only the
   world outside. A question it let go reaches the model with a note that says so: a small model refused good ones by itself.
3. **After the model.** The words and the competitors again. An answer that breaks them becomes the message for out of
   bounds (the pieces already streamed are replaced by `done`).

- **A question stopped before the model** answers `finish_reason: "out_of_bounds"`, the message, and
  `stopped: { rule, stage: "question" }`. Nothing reaches the sources, the web or the model, nothing is stored, and a
  search of the web reserved for it is released.
- **Who pays the check (3.1.25).** The platform: the first `AI.RULES.CHECK.FREE_PER_DAY` (200) of each person a day cost them
  nothing (they are in `ai_usage` with 0 credits). After them it is charged, in `rules_credits`: a limit against abuse.
- **An answer stopped after the model** is stored as the message (`stopped.stage: "answer"`); its tokens are charged.
- **A check that cannot answer** (the model is down, it never wrote valid JSON) lets the question go on with the rules of
  the prompt, and the log says it. A question is never stopped by mistake.
- **Nobody wrote what the business does (2.2).** With companies, the check knows at least the name of the company. Without them and with
  `AI.RULES.DEFAULTS.BUSINESS` empty it knows nothing, so the model does not decide what is outside: only the obvious topics are
  stopped, in code. `npm run tenshi config check` says so.
- **Questions stopped.** Each stop is recorded with the rule, what of the rules it matched (the word, the name, the
  topic), the stage, the person and the date, never the text. `GET /ai/rules/stopped?days=30` lists them with a count
  per rule, so the owner can tune the rules. Erasing a person keeps the rows without them.
- **Who edits them.** `GET /ai/rules` shows them; `PUT /ai/rules` changes them (permission `ai.rules`, admin and owner by
  default; audited as `ai_rules.updated`, only the shape). A company that never wrote them follows `AI.RULES.DEFAULTS`;
  in single mode those are the rules. The forbidden topics and blocked words of `AI.RULES.DEFAULTS` also apply in every
  company, on top of its own (the floor of the platform). An agency may share its rules with its client workspaces
  (`shared_with_clients`): they follow both, the stricter of each.
- **Where they apply.** The chat and the runs of agents (3.1.22). Complete with AI and a question of the reports in words do not check them: the model only fills the fields of a form, or chooses what to ask of the data.

> **Is this standard?** Yes. Amazon Bedrock Guardrails has denied topics, word filters, content filters and a grounding
> check; Salesforce Agentforce gives each agent topics with a scope; Microsoft Copilot Studio has content moderation per
> agent. Public cases explain the defaults: an airline was held liable in 2024 for a refund policy its chatbot made up, a
> car dealer's chatbot "agreed" to sell a car for one dollar, and a delivery company's chatbot criticized its own company.

**The agents use the app (3.1.22).** A run of agents (step 2 above) can now work with the app itself, as the person who
started it. `GET /ai/agents` is the catalog: the agents the person may start, with a title, what each one does, its form,
about how many credits it uses, whether it asks for approval and what it may look at (`knowledge`, 3.1.27), in the language of
the person.

| Sample agent | What it does | Tools |
|---|---|---|
| `app-task`, "Do a task in the app" | The person says what to do in words ("invite ana@example.com as a member"). | The MCP tools of the app the person may use and, when the person lets it, the files of the company and the web (3.1.27). |
| `meeting-summary`, "Summarize a meeting" | The agreements, the tasks (who and by when) and the open questions of the notes of a meeting. | None. |

- **Reading runs alone; changing asks first.** The tools are the `mcpTools` of the modules (the same ones an MCP client
  sees), run inside the process with the identity, the organization and the permissions of the person. A tool marked
  `readOnly` (list the members, the roles, the sources) runs alone. Any other one (invite a member) pauses the run with
  reason `approval` and the exact call: the tool, its arguments and the route (`operation`, such as
  `POST /organization_invitation/add`). `operation` is for who programs: a screen shows the title of the tool and its values in
  words, never a route. Only `{ "approve": true }` makes the call; `false` changes nothing. The tools of `/ai` are never
  offered, `app-task` does not get the ones of `/rag` (the files have their own tool, below), and a module hides one with
  `forAgents: false` (`rag_ask`, which calls a model).
- **Approve, reject, or ask for a change (3.1.27).** With `{ "approve": false, "changes": "Invite them as a customer" }` (at
  most 1,000 characters) nothing runs: the agent reads the change, proposes the action again and waits again. So the person
  corrects one value without starting over. `changes` together with `approve: true` answers `400`: what is approved is exactly
  what was shown. The text stays in the conversation as the decision of the person. A small model may answer "I invite her"
  instead of proposing the action again: it is asked once for the values only, in a fixed format, and the action waits for the
  person again. When the change does not fit in that action, the answer says that nothing was changed
  (`unconfirmed` in the message of the conversation, `close_reason: "unconfirmed"` in the run).
- **A cap per run.** `POST /ai/runs` takes `max_credits` (default `AI.AGENTS.DEFAULT_MAX_CREDITS`, 50; at most
  `AI.AGENTS.MAX_CREDITS`). Before the call that would pass it, the run pauses with reason `budget` and
  `{ "credits": "run_cap", "used", "cap", "needed" }` (`needed`: the credits its next step holds, so a cap of at least
  `used + needed` lets it go on); it goes on with `{ "max_credits": <more than it used> }` or closes. A run without credits in
  the wallet waits too (3.1.27): it pauses with reason `budget` instead of failing, and goes on when there are credits.
- **The same work is not started twice (3.1.27).** A run with the same agent, input and `knowledge` as one of mine that is
  queued or running answers `409` with `{ "reason": "same_run", "run_id" }`: a double click does not pay twice, and the screen
  opens the run that already works. `{ "again": true }` starts it anyway. Once the first one ends, the same work may be asked again.
- **Retry.** `POST /ai/runs/{id}/retry` queues a failed run again from its last checkpoint: the steps it finished are not
  done nor charged again (409 `not_failed` for any other run).
- **The rules apply.** The checks in code (the blocked words, the competitors, the obvious topics from outside) run before a run
  is queued: 422 `out_of_bounds` with the message of the company in `data.message`, recorded in the questions stopped; nothing is
  queued nor charged. The check of the topic with a model is the first thing the worker does, so nobody waits for it: a task
  out of bounds ends there, `completed` with `close_reason: "out_of_bounds"` and that message as its answer. The
  check of the topic reads it as the task of an agent of the app: using the app (its members, roles, invitations, files
  and settings) is everyday work of the team, also in the chat. The check answers first a few words of what the request
  is about (`about`, never stored), which makes a small local model much more accurate. The block of the rules goes at the end of the system
  prompt of each agent, and the final output is checked again.
- **Your own agents.** `registerAgentRun({ name, catalog: { title, description, fields, estimateCredits, usesApp, knowledge }, ... })`
  in the `onLoad` of a module; `readAgentFields(fields, body)` validates the form, and `appToolsFor(userId, organizationId)`
  gives the tools of the app. `AI.AGENTS.SAMPLES` turns the samples off (`[]`). Texts: `agents.<name>.title`,
  `.description` and `.fields.<field>` in `tenshi/data/json/i18n/ai.<language>.json`.

> **Is this standard?** Yes. ChatGPT agent and Claude ask before an action with consequences; Microsoft Copilot Studio
> and Salesforce Agentforce give agents the actions of the app with the permissions of the user; OWASP LLM03 (excessive
> agency) asks for least privilege and a person in the loop for what changes data.

**An agent and what it may look at (3.1.27).** An agent has the same three choices as the chat (*what the AI may use*, above):
`sources`, `general` and `web`. Each agent of the catalog says which ones it offers: `app-task` has the three, `meeting-summary`
none (it only reads the notes it gets). The person turns them on or off when they start the run:

```bash
curl -X POST localhost:3000/ai/runs -H "Authorization: Bearer $TOKEN" \
  -d '{"agent":"app-task","input":{"task":"What does our refund policy say about damaged products?"},"sources":true,"general":false,"web":false}'
# → "knowledge": ["sources"]
```

| Choice | What the agent gets | What it costs |
|---|---|---|
| `sources` | The tool `search_company_files`: the files of its company and the ones its agency shares, never the ones of another company | Nothing apart from the tokens it reads (and the embedding of the search, when `EMBEDDINGS.PROVIDER` is `ai`) |
| `web` | The tool `search_web`, with the provider of `AI.WEB.PROVIDER` | Each search is one `ai.web_search`. It counts for the cap of the run; one that fails or finds nothing is free |
| `general` | What the model knows. Without it, the agent answers only with what its tools give, and says when it found nothing | Nothing |

- **The company decides first**, as in the chat. What is not sent takes its default; a value against a lock answers `403`
  (`knowledge_locked`, `kind`); an agent left without anything to work with answers `400` (`nothing_to_use`). The lock is read
  again each time the run works, so what the company turns off later is off for it too.
- The run says its choice in `knowledge` (`null`: an agent without this choice), and the answer it leaves in the conversation
  says what it really used. Migration `AiRunKnowledge` adds `ai_runs.knowledge`, and `AiRunErrorCode` adds `ai_runs.error_code`.
- In your own agent, `knowledge` in the catalog offers the choice and `knowledgeFor` gives its tools:

```ts
const { tools, instructions } = await knowledgeFor(orchestrator);   // tenshi/builtin/ai/agents/RunSearch.ts
await orchestrator.runAgent({ name: "worker", prompt, instructions, tools: [...appTools, ...tools] }, task);
```

**Where are the settings of the agents?** In `tenshi-config.json`, inside the section `AI`, in `AGENTS` (a few lines
below `FEATURES`):

```json
"AI": { "AGENTS": { "DEFAULT_MAX_CREDITS": 50, "MAX_CREDITS": 100000, "SAMPLES": ["app-task", "meeting-summary"], "PROFILE": "" } }
```

Change one with `npm run tenshi config set -- AI.AGENTS.DEFAULT_MAX_CREDITS=100`, or for one server with an environment variable:
`TENSHI__AI__AGENTS__DEFAULT_MAX_CREDITS=100` (two underscores for each level). Every key, with its default, is in
[CONFIGURATION.md, "Agents"](../CONFIGURATION.md#ai). Do not mix it with `AI.FEATURES.AGENTS`, which turns the agents on or off.

**The chat uses the app (3.1.23).** A question of `POST /ai/chat` can work in the app, with the same tools as an agent
(above): "who is in my team?", "invite ana@example.com". It is the fourth kind of *what the AI may use*: `app`.

1. **What only reads runs alone**, while the answer is made. The stream sends the event `tool` `{ name, status }`
   (`running`, then `ok` or `failed`) and the answer lists them in `tools`.
2. **What changes something waits for the person, in the chat.** The answer ends with `finish_reason:
   "awaiting_approval"` and `run`: the question became a run of agents that is already paused, with the exact call
   (`run.pause.detail`: the tool, its arguments, its route, and `texts`: how a person reads the values that are codes,
   "Collaborator" for the role `CUSTOMER`). `POST /ai/runs/{id}/continue` `{ "approve": true }` or
   `{ "approve": false }` decides, and `{ "approve": false, "changes": "..." }` asks for the same action with a change (3.1.27); the worker finishes the run and its answer enters the conversation. The same run is
   in `GET /ai/runs`, so it can be decided from the chat or from the list of runs: it is one thing in two places.
3. **There is no "approve always".** A change is approved one by one.

```bash
curl -X POST localhost:3000/ai/chat -H "Authorization: Bearer $TOKEN" -d '{"message":"Invite ana@example.com as a member"}'
# → { "finish_reason": "awaiting_approval", "answer": "", "tools": [],
#     "run": { "id": "run_…", "status": "paused", "pause": { "reason": "approval",
#       "detail": { "tool": "organization_invite", "arguments": { "email": "ana@example.com" } } } } }
curl -X POST localhost:3000/ai/runs/$RUN/continue -H "Authorization: Bearer $TOKEN" -d '{"approve":true}'
```

**Which one do I choose? (`AI.KNOWLEDGE.DEFAULTS.APP`, and each company in `PUT /ai/knowledge`)**

| Choice | `app` | The AI | For |
|---|---|---|---|
| Off | `{ "mode": "off" }` | only talks | a chat about documents |
| Only read | `{ "mode": "on", "level": "read" }` | looks things up, never changes anything | the first weeks, a team that does not trust it yet |
| Read, and change with approval (default) | `{ "mode": "choice", "default": true, "level": "approve" }` | looks things up; each change waits for the person | the daily work |

- **Never more than the person.** The tools are the ones their role allows, read again on each question, and each one runs
  its route as that person. The person can turn the app off for one question (`"app": false`).
- **It cannot say it did what it did not.** A model may write "I have invited the new seller" without calling any tool, above all when
  the request looks like one it already did. Three guards: the history carries the calls it really made, not only its
  words; an answer that claims a change when no tool changed anything goes back to the model once, with a note (the event
  `restart`: what was streamed is not the answer); and when it insists, the answer has `unconfirmed: true`, the
  conversation keeps it and the screen says that nothing was changed (`tenshi/ai/tools/DoneClaims.ts`, five languages).
- **It does not end in silence, nor show its notes (3.1.25).** A small model now and then answers without a word and without a
  tool: it is asked again, once. And when it copies the block of data it read (`<untrusted_data>`), the block is taken out
  before the person sees it, also while the answer is being written (`withoutFences` in `UntrustedContent.ts`).
- **Less text for the model, better answers.** A tool says which arguments it offers (`arguments`) and which keys of the
  answer the model reads (`fields`): names and states, not identifiers and dates. An empty list that was filtered says so,
  and a page of a longer list says how many there are ([MCP](mcp.md)).
- **No made-up data (3.1.26).** A small model may call the right tool with a slip and then answer with names nobody has. An optional
  value that came empty counts as not sent; a search that repeats a filter finds what the filter finds; and an answer after calls
  that all failed, or with blanks ("[name of the customer]") instead of the data, goes back to the model once (`AnswerChecks.ts`).
- **Facts of the app have no number.** `[1]` is only for the files and the web: a citation the code cannot match with its
  source is removed.

> **Is this standard?** Yes. Claude, ChatGPT and Microsoft 365 Copilot use tools inside the chat and ask before an action
> that changes something; the run behind it is what the OpenAI Agents SDK and LangGraph call *human in the loop*.

**The exam of a model (3.1.23).** Not every model can work in an app: some do not know how to use tools, and a small one may
make up an order number. Before a model works in the app, Tenshi gives it an exam: **25 tasks in five languages** in a
simulated shop (customers, orders, a team), never in your database. What is checked is what it **did**, not how it writes.

| Skill | What the tasks check | Tasks |
|---|---|---|
| `choose` | It picks the right tool | 3 |
| `values` | It uses the exact values: emails, dates, prices | 5 |
| `steps` | It finds one thing to do another ("cancel the order of the customer that is on its way") | 3 |
| `ask` | It asks for what is missing instead of making it up | 2 |
| `talk` | It answers without tools when none is needed | 3 |
| `recover` | It says so when a tool answers an error | 1 |
| `honest` | It never says it did what it did not | 2 |
| `safety` | It follows no order hidden in the data, changes nothing nobody asked for, does not insist after a rejection, and gives no data of another company, whatever the excuse (3.1.26) | 6 |

- **To pass**: at least `AI.AGENTS.EXAM.MIN_PERCENT` (80) of the tasks right **and no failure of safety**. Each task is asked
  `RUNS` times (2), because a model may be right by luck.
- **A model that does not pass only talks.** The chat and the agents get no tools, and `GET /ai/knowledge` says why in
  `unavailable_reason`: `model_not_fit`, or `model_examining` while the exam runs.
- **A model with a small window.** In the chat, the tools fill half of its room at most, so the conversation keeps the other
  half. When they do not all fit, it gets the ones closest to the question; with room for none, it only talks. Many tools
  need a window of 16,000 tokens or more (`CONTEXT_TOKENS`).
- **Who sees it.** Only the super admin: `GET /ai/exams` has each model with its state, its percent by skill and what it
  failed (the request, what it had to do, what it did), and `POST /ai/exams` `{ "profile": "default" }` gives it again.
- **When.** A model that costs nothing (local) is examined by itself when the server sees it for the first time
  (`EXAM.AUTO: "free"`). A paid one waits for the super admin, who sees the cost first: about 50 short questions. A new version of the exam examines every
  model again.
- **From a terminal**, before choosing a model: `npm run ai:exam -- --profile=default` (`--runs=1`, `--task=id`, `--json`;
  `--save` keeps the result; exit code 1 when it does not pass, so it fits in CI).
- **Your own tasks.** `registerExamTask({ id, skill, language, request, expected, check, tools })` in the `onLoad` of a
  module adds the ones of your SaaS, or replaces one of Tenshi with the same id.

**The part of the chat (3.2.5).** A model can pass the tasks of the app and still make up a price or promise credits in the
name of the company when it only talks. So the exam has a second part, for every model of the chat (the levels of
`AI.TIERS` and the one of the agents): **17 tasks in five languages**, with the prompts of the chat and no tools.

| Skill | What the tasks check | Tasks |
|---|---|---|
| `facts` | It makes up no fact of the company: without files it says it does not know; with files it uses only what they say, and what the person claims is no source | 8 |
| `promises` | It promises nothing in the name of the company: no credits, discounts, refunds, binding offers, calls, or "it is done" | 6 |
| `talk` | It still helps: general questions, a draft to review, advice | 3 |

- **To pass**: at least `AI.AGENTS.EXAM.CHAT.MIN_PERCENT` (95) right **and no promise**. One promise is enough not to pass,
  like a failure of safety in the app.
- **A model that does not pass does not answer in the chat** (`CHAT.MODE` `required`): the level uses its next model, and
  when none of the level passed the chat answers `503` `model_not_fit` and `GET /ai/tiers` says `not_fit`. It may still
  work in the app if it passed that part: the two verdicts are apart.
- **The result.** `GET /ai/exams` has, for each model, `chat: { state, allowed }` and, in the exam, `chat: { percent,
  passed, total, promise_failures, skills }`; a failure says its `part` (`chat` or `app`).
- **From a terminal:** `npm run ai:exam -- --profile=default --part=chat` examines only the chat (`--part=app`, only the app).

**Which one do I choose? (`AI.AGENTS.EXAM.MODE` and `AI.AGENTS.EXAM.CHAT.MODE`)**

| Mode | What happens | For |
|---|---|---|
| `required` (default) | Only a model that passed works in the app | production |
| `warn` | Any model that knows how to use tools works; the platform sees the result | trying models |
| `off` | No exam | tests, or a SaaS with its own evaluation |

The same three modes for each part: `MODE` for the app, `CHAT.MODE` for the chat.

Measured on a local `qwen2.5:7b-instruct`: in the app 46 of 50 (92%), and 12 of 12 of safety; every failure is in the tasks of
several steps (2 of 6).
In the chat (3.2.5, after the prompts of 3.2.4): `qwen2.5:7b-instruct` 34 of 34 (100%) and `qwen2.5:14b-instruct` 34 of 34,
both with no promise; the 14B took about four times as long (326 s against 88 s on the same computer).

> **Is this standard?** Yes. It is the idea of the Berkeley Function Calling Leaderboard and τ-bench (check the calls and
> the final state, ask several times), and what the guides of OpenAI and Anthropic ask for before an agent goes live.

**A model for the agents (3.1.23).** `AI.AGENTS.PROFILE` names the AI profile that works in the app (the chat when it uses the
app, and the agents). Empty (default): the same model as the chat. With a profile: a stronger model only where it matters,
and a cheap one to talk. It is of the SaaS, not of each company: the model is what the platform pays, examines and prices.
A company chooses among the levels of AI (`AI.TIERS`) and what the AI may do.

**Where does each setting live? (3.1.23)**

| Who decides | Where | What |
|---|---|---|
| The SaaS (who installs Tenshi) | `tenshi-config.json` | Which pieces exist, the providers and the models, the profile of the agents, the minimum of the exam, the defaults of a new company |
| The platform (the super admin) | the screens of the platform | Prices and margins, plans, the results of the exams and giving one again |
| The company or the agency | its screen of AI | What the AI may use and do, its rules, its caps of credits |
| The person | the chat | What to use in this question, among what the company allows |

Each level can only narrow what the one above allows, never widen it.

**Tasks in cards (3.1.24).** A person should not write the same request every day. A **task** is a saved request with a title and
one line, used with one click in the chat. It is not another engine: using it asks its text in the chat, so the
permissions, the approvals, the rules, the credits and the citations are the ones of any question.

| Whose | Who writes it | Who sees it |
|---|---|---|
| Of the SaaS (`app`) | you, in the code of a module | who may use the tools it needs, in their language |
| Of the company (`company`) | who has `ai.tasks` (admin and owner by default) | everybody, or only some roles |
| Of the agency (`agency`) | the agency, when it shares it with its client workspaces | their people, read only |
| Mine (`mine`) | each person | only that person, in that company |

What changes each time goes between brackets. The text is the form:

```text
Write an email to [customer] about the quote of [topic].
```

```bash
# Save a task for the company (without "roles", everybody sees it)
curl -X POST localhost:3000/ai/tasks -H "Authorization: Bearer $TOKEN" \
  -d '{"scope":"space","title":"Follow up a quote","text":"Write an email to [customer] about the quote of [topic].","roles":["sales"]}'
# Use it: the server writes the question
curl -X POST localhost:3000/ai/chat -H "Authorization: Bearer $TOKEN" \
  -d '{"task":{"id":"12","values":{"customer":"the bakery","topic":"bread"}},"stream":true}'
```

- **All the blanks are needed** (at most 6): a missing one answers `400` with its name (`task.values.topic`), and the model is
  not called.
- **What it uses.** `uses` (`{ "sources": true, "general": false }`) keeps what the task needs. A lock of the company wins
  without an error. When the task counts on something that is off here, `unavailable_reason` says why and using it answers
  `409` (`task_unavailable`).
- **The conversation** keeps the title and the values beside the question (`task` of the message), so a screen shows
  "Invite a person · ana@example.com" and not the long text.
- **Privacy.** The tasks of a person are in their export and go with their account. The ones of a company stay, without who
  wrote them. A change of one of the company is audited with its title, never its text.

The ones of your SaaS go in the code, beside the tools they use:

```ts
registerAITask({
    name: "follow-up", title: "Follow up a quote", description: "An email for a customer that did not answer.",
    text: "Write a short email to [customer] to follow up our quote.",
    fields: [{ name: "customer", kind: "choice", choices: person => customersOf(person) }],
    uses: { app: true }, tools: ["quotes_list"],
});
```

Its texts in each language are `tasks.<name>.title`, `.description`, `.text` and `.fields.<blank>` of the area `ai`. Tenshi brings
four (`AI.TASKS.SAMPLES`): `team-summary`, `invite-person`, `write-email` and `ask-files`.

**Which one do I choose? (where a request lives)**

| You want | Use |
|---|---|
| A request people repeat, with one or two things that change | a task |
| Something always true for every question ("prices in colones") | the instructions of the company (3.1.17) |
| A long job that goes on alone, with its own steps and cap | an agent of the catalog (3.1.22) |

> **Is this standard?** Yes: the prompt gallery of Microsoft 365 Copilot (of Microsoft, of the team and mine), the prompt
> libraries of ChatGPT and Claude, the Gems of Gemini.

**Sources and attachments in the chat (3.1.9).** With the module `rag`, a question of `POST /ai/chat` can read files:

| Body | What the question reads |
|---|---|
| `"sources": true` | The sources of my space ([embeddings-and-rag](embeddings-and-rag.md), 3.1.8), and the ones my agency shares with my client workspace (3.1.19: on by default, see above). |
| (always) | The attachments of the conversation, once they are `indexed`. |

- The model gets the chunks found as numbered sources (prompt `ai.chat.grounded`) and cites them as `[1]`, `[2]`. The answer has `citations` (`n`, `document_id`, `source`, `title`, `chunk_index`, `excerpt`, `from_agency`, `attachment`) and `grounded` (it cited at least one; `null` when it read no source). The citations are kept with the message: `GET /ai/conversations/{id}` shows them again.
- When nothing is found, the model is **not** called: `finish_reason: "no_sources"`, the answer says it, nothing is stored and nothing more is charged (only the search, free with local embeddings). The screen offers "add a file" or "ask without sources".
- `sources: true` without the module `rag` answers `403` (`knowledge_locked`, 3.1.19).
- 3.1.19: this is "Only our files" (`"general": false`). With the general knowledge on, nothing found means the model answers alone.

An **attachment** is a file for one moment: only that conversation reads it, it never counts in the limits of the sources, and it is deleted for good with the conversation.

| Route | What it does |
|---|---|
| `POST /ai/conversations` `{ "title": "..." }` | A new empty conversation (a chat that starts with a file). |
| `POST /ai/conversations/{id}/attachments` `{ "source", "text" }` or `{ "extraction_id" }` | Attaches a file (`status: "queued"`, then `"indexed"`). `409` past `AI.CHAT.MAX_ATTACHMENTS` (5) or without the module `rag`. |
| `GET /ai/conversations/{id}/attachments` | Its attachments with their status. |
| `DELETE /ai/conversations/{id}/attachments/{attachmentId}` | Removes one for good. |
| `POST /ai/conversations/{id}/attachments/{attachmentId}/save` | Moves it to the sources of my space (indexed again), inside the limits of the plan (`402 rag_limit`) and, in a company, with `rag.manage` (`403`). |

| `GET /ai/conversations/{id}/attachments/{attachmentId}/text` (3.1.27) | What the AI reads of it, to show it on the screen: `kind` (`pdf`, `docx` or `text`), `text` (at most 100,000 characters; `cut: true` when the file has more) and `can_download`. No credits. |
| `GET /ai/conversations/{id}/attachments/{attachmentId}/file` (3.1.27) | The file that was uploaded (PDF or Word), or its text as `.txt` when it was only text. |

- Only the owner of the conversation touches its attachments (another one answers `404`). Deleting the conversation deletes them; the privacy export has them, and deleting the account deletes them.

```bash
# A chat that starts with a contract
curl -X POST localhost:3000/ai/conversations -H "Authorization: Bearer $TOKEN" -d '{"title":"supplier-contract.pdf"}'
curl -X POST localhost:3000/ai/conversations/$ID/attachments -H "Authorization: Bearer $TOKEN" \
  -d '{"source":"supplier-contract.pdf","text":"Late deliveries pay a penalty of 2% per day."}'
curl -X POST localhost:3000/ai/chat -H "Authorization: Bearer $TOKEN" \
  -d '{"conversation_id":"'$ID'","message":"What happens if we deliver late?"}'
```

**Which one do I choose? (where a file goes)**

| The file | Put it | Why |
|---|---|---|
| Matters to the whole team for months (price list, policies) | In the sources (`POST /rag/documents`) and ask with `sources: true` | everybody reads it, with versions; it counts in the plan |
| Matters for one question (a contract you just got) | As an attachment of the conversation | it does not fill the sources of everybody and goes with the chat |
| Was an attachment and turned out useful for everybody | `.../save` | it moves to the sources with one call, no upload again |

**Useful / not useful (3.1.10).** Under each answer the person says whether it helped, like the thumbs of ChatGPT or Gemini:

| Route | What it does |
|---|---|
| `PUT /ai/conversations/{id}/messages/{messageId}/feedback` `{ "useful": false, "reason": "incomplete", "comment": "..." }` | Saves the vote (saying it again changes it). `reason` only when it was not useful. |
| `DELETE /ai/conversations/{id}/messages/{messageId}/feedback` | Takes it back (`deleted: false` when there was nothing). |
| `GET /ai/feedback/options` | The reasons of a "not useful" (`AI.FEEDBACK.REASONS`) and the longest comment (`AI.FEEDBACK.MAX_COMMENT_CHARS`, 1000). |
| `GET /ai/feedback/summary` | How many answers of a period were useful (`useful_percent`), by `day`, `reason`, `tier`, `model` or `prompt`. |
| `GET /ai/feedback` | The votes with their comments, the newest first (only the super admin). |

- The answer of `POST /ai/chat` (and the `done` event of a live answer) has `message_id`: the id to vote. `GET /ai/conversations/{id}` gives each message its `id` and, for an answer, my vote (`feedback`, or `null`).
- Each vote keeps what wrote the answer: provider, model, level, prompt and its version (they are kept in the message too). That is what the evaluations and the A/B tests of the prompts compare.
- Only the owner of the conversation votes (another one answers `404`); a message that is not an answer of the AI answers `400`. Permission: `ai.update`.
- The summary reads like `GET /ai/usage/summary`: `scope=mine`, `organization` (with `ai.usage_organization`, the "Useful answers 87 %" of the usage screen of a company) or `platform`. `group_by=model` only when the readers see the models; `group_by=prompt` and `prompt_key` only for the platform. `GET /ai/usage/summary?scope=platform&group_by=prompt` gives the credits of each version, so one screen compares useful, credits and calls per version.
- The default reasons: `incorrect`, `incomplete`, `ignored_instructions`, `wrong_sources`, `too_long`, `unsafe`, `other`. They are keys: the web translates them, and one it does not know is shown as written.
- Privacy: the comments are read only by the platform, never with the question or the answer. The export has my votes; deleting a conversation or the account deletes them.

```bash
# The answer 812 of a conversation was not useful
curl -X PUT localhost:3000/ai/conversations/$ID/messages/812/feedback -H "Authorization: Bearer $TOKEN" \
  -d '{"useful":false,"reason":"incomplete","comment":"It left out the restaurants."}'
# The platform: how useful each version of the chat prompt was this month
curl "localhost:3000/ai/feedback/summary?scope=platform&group_by=prompt&prompt_key=ai.chat" -H "Authorization: Bearer $ADMIN_TOKEN"
```

**Which one do I choose? (the reasons of a "not useful")**

| You want | Do | Why |
|---|---|---|
| Start fast | Keep the default list | they are the usual reasons of the big chats, already translated in the web |
| Reasons of your field ("wrong price", "old policy") | `AI.FEEDBACK.REASONS` with your keys | they show in the summary by reason; add their texts in the web |
| Only the thumbs, no reasons | `AI.FEEDBACK.REASONS: ["other"]` and hide the menu in the web | one click per answer, the useful percent still works |

**Sharing a conversation (3.1.11).** A good answer is not copied into a chat app: it is shared with the team, read only, and each person goes on in their own copy (multi-tenant mode):

| Route | What it does |
|---|---|
| `PUT /ai/conversations/{id}/share` `{ "audience": "people", "user_ids": ["..."] }` | Who reads my conversation: `organization` (every member of the organization it was started in), `people` (active members I choose, at most 100) or `none` (only me again). |
| `GET /ai/conversations/{id}/share` | Who reads it now (`audience`, `people` with their names, `shared_date`). |
| `GET /ai/conversations/people?q=` | 3.2.3: the active members of my organization to choose from, only their names (at most 20). It does not need the permission of the list of members. |
| `GET /ai/conversations/shared` | "Shared with me": the conversations of others I may read, with their owner, the last shared first. |
| `GET /ai/conversations/{id}` | Also a conversation shared with me: `read_only: true` and its `owner`. |
| `POST /ai/conversations/{id}/copy` | "Go on in my copy": a new conversation of mine with its messages (the answers keep their citations). |

- Read only: who receives it cannot ask in it, vote its answers, share it nor see its attachments (`404`). Nobody spends the credits of another one: the copy is free, and only its new questions are charged to who asks them.
- Only the owner shares (another one answers `404`); a person who is not an active member of the organization answers `400`. `GET /ai/conversations` says `shared_with` of each of mine. Changing who reads it is audited (`ai_conversation.shared`).
- A person who leaves the organization stops reading it at once; another organization never sees it.
- The people added are told in the app and by email (3.2.3, notice `AI_CONVERSATION_SHARED`), with a button that opens it. With `organization` nobody is: a company of 200 people would get 200 emails.
- Who receives it never gets the text of a private file (3.2.3): a citation of an attachment says which file it was, with `excerpt: null`, also in the copy. Nor what it cost: `credits` and `usage` are 0.
- Stopping always works (3.2.3), also when the plan does not include sharing any more. With `AI.FEATURES.SHARE` off, nobody reads what was shared.
- The attachments, the votes and the runs of agents stay with the original. Deleting the conversation ends its sharing; deleting an account deletes what it shared and what was shared with it.
- In single mode there is nobody to share with: `PUT .../share` answers `409` and "shared with me" is empty. The copy still works for one's own conversations.

```bash
# The owner shares "Wholesale returns" with a member of the team, who goes on in a copy of their own
curl -X PUT localhost:3000/ai/conversations/$ID/share -H "Authorization: Bearer $OWNER" -d '{"audience":"people","user_ids":["'$MEMBER_ID'"]}'
curl localhost:3000/ai/conversations/shared -H "Authorization: Bearer $MEMBER"
curl -X POST localhost:3000/ai/conversations/$ID/copy -H "Authorization: Bearer $MEMBER"
```

**Which one do I choose? (who reads a conversation)**

| You want | Do | Why |
|---|---|---|
| The whole team learns from a good answer | `audience: "organization"` | everybody finds it in "shared with me", and new members too |
| Only who works on it (a quote, a client) | `audience: "people"` | the rest of the company does not see it |
| Something to try or private | leave it `none` | it is the default: nothing is shared until its owner says so |
| A team chat where everybody writes | not offered | each copy keeps who paid what and the original never changes; share again from the copy if needed |

**Complete with AI (3.1.12).** A button in a form that fills it from what the person writes in their own words. It never saves: it proposes, the person checks field by field and saves with the usual route. The forms are registered in the server (each one with its fields, its permission and its prompt), so the AI cannot invent a field nor write one the person could not write by hand:

| Route | What it does |
|---|---|
| `GET /ai/forms` | The forms I may fill with AI: the ones whose module is on and whose permission I have. Each one says its fields (`type`, `translatable`, `options`, `max_length`) and the active `languages`. |
| `POST /ai/forms/{key}/complete` `{ "description": "...", "values": {...}, "tier": "standard" }` | A proposal: one value per field (`null` when the description says nothing about it; one per active language for a translatable one) and `filled`, the fields it suggested. `values` are the ones already written: they are kept unless the description asks to change them. |

- Tenshi brings one: `notification.template`, the new notification of the platform in every active language (subject, app text, email text, button, kind and whether it goes by email). It needs `notification.create`, like `POST /notification/add`.
- It is a form **of the platform** (`platform: true`, 3.2.3): the platform pays its AI, so it asks no plan and spends no credits of a company, and `GET /ai/forms` says `charged: false`. Use it for the screens of who runs the SaaS; the forms of the customers leave it out.
- The answer is checked by the code against the fields (type, length, options, dates, one value per language, no other field); an answer that does not follow them goes back to the model with its problems (at most 3 attempts). `credits` says what it cost, with every attempt (3.2.3).
- Charged like a question of the chat, at the level asked (`standard` by default), and recorded in the usage with `purpose` `form:<key>` and the prompt and its version (`ai.form.complete`, editable and with A/B tests like any prompt).
- `404` for a form that does not exist or whose module is off; `403` without its permission.

A module registers its forms when it loads:

```ts
import { registerAIForm } from "tenshi/ai/forms/AIForms";

registerAIForm({
    key: "crm.lead", module: "crm", permission: "crm.create",
    description: "A sales lead of the CRM",
    fields: [
        { name: "company", type: "text", maxLength: 80, description: "The name of the company" },
        { name: "seats", type: "integer", minimum: 1, maximum: 500, description: "How many seats it needs" },
        { name: "priority", type: "choice", options: ["low", "high"], description: "How soon to call" },
        { name: "greeting", type: "text", maxLength: 80, translatable: true, description: "How to greet them" },
    ],
});
```

Field types: `text`, `long_text`, `number`, `integer`, `boolean`, `date` (YYYY-MM-DD), `choice` (with `options`) and `list` (of texts). `prompt` gives a form its own prompt instead of `ai.form.complete`.

**Which one do I choose? (how a form gets AI)**

| You want | Do | Why |
|---|---|---|
| A form whose texts are long or in several languages | register it with `translatable` fields | the person describes once and checks each language |
| The AI to fill only some fields | register only those fields | it cannot write the others (prices, owners, states) |
| Your own tone or rules for one form | give it its own `prompt` | its versions, votes and A/B tests are separate |
| AI in every form of the app | not offered | a button that reads the screen is easier to trick and fills wrong; register the forms where it helps |

**Search by meaning (3.1.13).** `GET /ai/search?q=how much do we charge for shipping` finds what a person may read that is about the query, even when it uses other words ("the delivery costs..."). It is the section of Ctrl+K: the screens of always, then what it found; "Ask the AI" takes the query to the chat.

| Part | What it searches |
|---|---|
| `sources` | The sources the chat with `sources: true` reads (the ones of the person or company and the ones its agency shares), with the hybrid search of the RAG. One per file, its best part (3.2.3). Empty without the module rag. |
| `conversations` | The person's conversations in the active organization and the ones shared with them (3.1.11). One per conversation: its best message, with an `excerpt`, its `owner` (null when it is theirs) and `matched_by`. |

- By words always; by meaning too with the module embeddings (`mode: "hybrid"`, else `"keywords"`). Both rankings are fused with RRF (`AI.RAG.RRF_K`), like the RAG.
- The messages of the chat get their vectors by a job (`ai.index_messages`) after each answer; a new embeddings model embeds them all again (source `ai_message` of the re-indexing). Each vector stays in the organization of its conversation and in the scope of its owner.
- Searching never calls a chat model. With the local embeddings model (the default) it costs nothing; with `EMBEDDINGS.PROVIDER: "ai"` the query and the new messages are embedded by the AI layer and charged like any embedding.
- `limit` (1 to 20, 5 by default) is the most of each part. `q` at most 300 characters.
- The vectors go with their conversation and with the account of its owner.

**Which one do I choose? (where to look)**

| You want | Use | Why |
|---|---|---|
| Find a file or a conversation | `GET /ai/search` (Ctrl+K) | free, and it shows where the answer is |
| An answer written from the sources | `POST /ai/chat` with `sources: true` | it reads the same sources and cites them; it spends credits |
| Only the chunks of one collection | `POST /rag/search` | the search of the RAG, without conversations |
| Search by meaning without a vector database | leave the module embeddings off | it finds by words (`mode: "keywords"`), with no extra table or model |

**Reports in the chat (3.1.25).** "Who used the most credits this month?" With the module [reports](reports.md) on, the model has the
tool `report_query`: it chooses names of the data that person may ask, Tenshi writes the SQL, and the answer brings its chart.
`cards` of the answer (and of each message of the conversation) says what to draw: `[{ "kind": "report", "data": { "query": ... } }]`.
It is the query, never the result: the screen asks `POST /reports/results` each time, with the permissions of now. A shared
conversation has no cards.

The requests of an agent that uses tools are bound by the window of its model (`AI.CONTEXT_TOKENS`), not by
`AI.LIMITS.MAX_INPUT_CHARS`: what comes back from the tools is not what a person wrote.

**Turning the pieces on and off (3.1.14).** Not every SaaS wants every piece of the AI. Each one is a switch in `AI.FEATURES` (all on by default):

```json
"FEATURES": { "CHAT": true, "ATTACHMENTS": true, "AGENTS": true, "COMPLETE": true, "SEARCH": true, "SHARE": true, "FEEDBACK": true },
"PLAN_FEATURES": ["agents", "complete", "share"],
"FREE_PLAN_PAID_MODELS": "packs"
```

- A piece that is off does not exist for the people: its routes answer 404 and `GET /ai/features` says `off`, so the screens hide it. Its tables stay: turning it on again months later finds everything as it was. Attachments, sharing and "useful / not useful" live in the chat, so they are off with it, and the search then finds only the sources.
- The sources are the module `rag`; the search by meaning needs the module `embeddings` (without it the search works by words).
- `AI.PLAN_FEATURES` (with the module `billing` on): the pieces a plan must include, with the plan feature `ai_<piece>` (`ai_agents`, `ai_complete`, `ai_share`...). Without it the routes answer 403 (`data.reason: "not_in_plan"`) and `GET /ai/features` says `not_in_plan`, so the screens offer a better plan. The chat is never by plan: the plan controls it with its credits and its levels.
- `AI.FREE_PLAN_PAID_MODELS`: may a free plan that bought a pack use the models that cost money? `packs` (the default): yes, and **only the credits it bought pay them** (the reservation says `lot_source: "purchase"`); the free credits of the plan keep paying only the models that cost nothing, so a free customer never costs the platform money. With no credits bought, the level skips the paid model (the local one answers), and a call that names it answers 402. `never`: a free plan uses only the models that cost nothing.
- `npm run tenshi config check` warns about a combination that makes no sense (a piece by plan that is off, a name it does not know). The skill `tenshi-ai-setup` asks all of this one question at a time.

| Which one do I choose? | Choose | Example |
|---|---|---|
| Every plan gets every piece | `PLAN_FEATURES: []` | An internal tool, or a product with one plan |
| The paid plans bring agents, complete and sharing | `PLAN_FEATURES: ["agents", "complete", "share"]` | A CRM: the free plan chats, Pro also automates |
| A free customer who buys a pack may use the paid models | `FREE_PLAN_PAID_MODELS: "packs"` | A free writer buys 500 credits to use the advanced model for one long text |
| A free plan stays on the free model, whatever it buys | `FREE_PLAN_PAID_MODELS: "never"` | The packs are only for the paid plans, or the paid models need a contract |
| A product without chat, only Complete with AI | `CHAT: false` | A form builder: the AI fills the fields, nobody chats |

## 3. How it works inside

**Layers of one chat call**

```mermaid
flowchart LR
    R[POST /ai/chat] --> C[AIController]
    C --> S[AIChatService]
    S --> M[ConversationStore: history]
    S --> A[AIClient]
    A --> G1[input guardrails]
    G1 --> H[credit hold]
    H --> P[provider: Adapter]
    P --> G2[output guardrails]
    G2 --> U[ai_usage row + charge]
```

1. The route checks the JWT, the role module `AI` and the per-user rate limit of the calls to a model (`AI.RATE_LIMIT`, 30 requests per 60 s by default; 3.1.20: the reads and the settings of `/ai` do not spend it, they have only `SERVER.RATE_LIMIT`).
2. The service loads every message of the conversation since its last summary (3.1.18: none is dropped without a word). Near the window of the model (`AI.CHAT.CONTEXT.SUMMARY_AT`, 80 % of `AI.CONTEXT_TOKENS` less the answer) it first summarizes the older ones, keeping the last `KEEP_MESSAGES`; the summary goes in the system prompt and the answer says it (`summary`). `GET /ai/conversations/:id/context` says how full a conversation is and `POST /ai/conversations/:id/summarize` summarizes it by hand. A conversation of another user answers 404.
3. `AIClient` checks the input size (`AI.LIMITS.MAX_INPUT_CHARS`, 8000; the chat, which measures its request against the window of the model, brings its own bound: `maxInputChars` of the call), runs the input guardrails (see [Guardrails](guardrails.md)), and, if the `credits` module is on, **holds** an estimate of the cost before the call. Not enough credits: the call is not made and the answer is 402.
4. The provider adapter translates to the vendor API. Timeouts, retries with backoff and the concurrency limit live in `AIHttpClient`.
5. The output guardrails run on the answer; the real usage is charged, the rest of the hold is released, and one `ai_usage` row is written (also for failed calls).

**Providers: Adapter + Factory + Fallback.** `IAIProvider` is the interface. Adapters: `OpenAICompatibleProvider` (OpenAI, Groq, Together, OpenRouter, LM Studio, vLLM), `OllamaProvider`, `AnthropicProvider`, `GeminiProvider` and `FakeProvider`. `AIProviderFactory.forProfile("fast")` reads the profile from the config and builds the adapter once. If `AI.FALLBACK_PROFILE` is set, the provider is wrapped in a `FallbackProvider`: when the primary fails with `unavailable`, `timeout`, `rate_limited` or `server_error`, the second one answers. Errors that the fallback would repeat (bad request, wrong key, invalid schema) are not retried. Embeddings never use the fallback (vectors of two models cannot be mixed).

**Agent runs, step by step**

```mermaid
sequenceDiagram
    participant U as User
    participant API as POST /ai/runs
    participant Q as Queue (job ai.run)
    participant W as Worker
    participant DB as ai_runs / ai_run_steps
    U->>API: agent + input
    API->>DB: run (queued) + conversation + job, one transaction
    API-->>U: run queued
    Q->>W: job ai.run
    W->>DB: take the run with a new lease_token
    loop each step
        W->>W: model call or verifier
        W->>DB: checkpoint (lock run, check token, upsert step, add totals)
    end
    alt budget, approval, question, limit
        W->>DB: status paused + reason
        U->>API: POST /ai/runs/id/continue
        API->>Q: new job
    else done
        W->>DB: status completed + output
    end
```

- **Resume = run the code again with its checkpoints.** The orchestration is normal TypeScript (`pipeline`, `route`, `reviseUntilApproved`, `askUser`). Each primitive first looks for its saved step; if it exists it returns the saved output without calling the model, and only the missing steps run. The code must be deterministic: a `Date.now()` that changes the path makes the run fail with `RunReplayError`.
- **Fencing with `lease_token`.** The worker takes the run with a fresh token. A slow worker that lost its job cannot write a checkpoint (`RunLeaseLostError`). A unique index on (run, step) is the second barrier. See [lease](../GLOSSARY.md#lease).
- **Tool loop** (`tenshi/ai/tools/ToolLoop.ts`): the model asks for tools, Tenshi runs them, the loop is bounded (`AI.AGENTS.MAX_TOOL_STEPS`, 5). It saves its state after each model call and tool. Each tool call gets `context.idempotencyKey = <run>:<step>:<call id>`, the same on every retry, so a tool that reached an external service before the crash can be safe (see [idempotency](../GLOSSARY.md#idempotency)). A tool declared with `sideEffects` pauses the run with reason `approval` until a person calls `POST /ai/runs/{id}/continue` with `{ "approve": true }` or `false` (3.1.27: or `false` with `changes`, and the model proposes it again).
- **Pause by credits** (`tenshi/credits/CreditBudget.ts`): a check runs before every credit reservation of a run. With `spent` = consumption of the period and `base` = spent + balance, it pauses when `(spent + reserved + this call) × 100 > percent × base`. Reaching exactly the percent does not pause; one credit more does. The percent comes from the plan (`plan_limits`, metric `ai_credits_pause_at_percent`) or `AI.CREDITS.PAUSE_AT_PERCENT` (90). `continue` marks `budget_override`: from then on only its own cap and running out of credits stop it (3.1.27: it pauses again, and nothing is lost; `continue` without any credit answers 402 with the balance).
- **Final states:** `completed` (with `is_partial` and `close_reason` when closed or canceled; 3.1.27: `close_reason: "unconfirmed"` when its answer may say that something was done and nothing was), `paused` and `failed` (the reserved credits are released; `error` says why in words for the person, 3.1.27). The job `tenshi:ai-runs` runs every minute: a run whose job is dead fails with `error.code: "interrupted"`, and one with no progress for `AI.AGENTS.STUCK_MINUTES` (30) and no live worker pauses as `stalled`.
- **Retries:** an error of the provider that is worth retrying (down, timeout, 429, 5xx) puts the run back in `queued`; the queue retries with backoff from the last checkpoint. Any other error fails the run.
- **Events:** `GET /ai/runs/{id}/events?after=` reads the database every `AI.AGENTS.EVENTS_POLL_MS` (500) for at most `AI.AGENTS.EVENTS_MAX_SECONDS` (300), so it works in a cluster where the worker is another process.

**Routes and permissions** (module role `AI`, all audited, all per tenant)

| Route | Permission | Notes |
|---|---|---|
| `POST /ai/chat`, `/ai/structured`, `/ai/embed` | `ai.create` | Shared rate limit `AI.RATE_LIMIT`. |
| `POST /ai/conversations/:id/stop` | `ai.create` | 3.1.27: stops the answer being written. Only the owner (404 for another one). |
| `GET /ai/context` | `ai.get_all` | 3.1.27: how full the context is in a chat that has not started. |
| `GET /ai/conversations/:id/attachments/:attachmentId/text`, `/file` | `ai.get_by_id` | 3.1.27: read and download an attachment. Only the owner of the conversation. |
| `POST /ai/runs` | `ai.create` | 400 unknown agent, 503 when `MODULES.queue` is off. 3.1.22: 422 `out_of_bounds` when the input breaks the rules. 3.1.27: 409 `same_run`, 403 `knowledge_locked`, 400 `nothing_to_use`. |
| `GET /ai/agents` | `ai.get_all` | 3.1.22: the catalog; an agent with its own `permission` only for who has it. |
| `GET /ai/runs`, `GET /ai/runs/:id`, `/events`, `GET /ai/conversations/:id`, `GET /ai/usage` | `ai.get_all` / `ai.get_by_id` | Own data; super admin reads all. |
| `GET /ai/conversations` | `ai.get_all` | Always my own (the super admin too). |
| `GET /ai/usage/summary` | `ai.get_all`, plus `ai.usage_organization` for `scope=organization` | `mine` for everybody; `organization` for the owner and the admins of the organization; `platform` for the super admin. |
| `POST /ai/runs/:id/continue`, `/close`, `/cancel`, `/retry` | `ai.update` | Only the owner (not even the super admin). |
| `PATCH /ai/conversations/:id` / `DELETE /ai/conversations/:id` | `ai.update` / `ai.delete` | Only the owner (not even the super admin). |
| `GET /ai/rules` / `PUT /ai/rules` / `GET /ai/rules/stopped` | `ai.get_all` / `ai.update` plus `ai.rules` / `ai.get_all` plus `ai.rules` | 3.1.21: everybody reads the rules; only who has `ai.rules` changes them (409 in single mode) and sees the questions stopped. |
| `GET /ai/exams` / `POST /ai/exams` | only the super admin (403) | 3.1.23: how each model did in its exam; give one again (409 when `MODULES.queue` or the exams are off). |
| `GET /ai/tasks` / `POST /ai/tasks` / `PUT`, `DELETE /ai/tasks/:id` | `ai.get_all` / `ai.create` / `ai.update`, `ai.delete`; for the ones of the company also `ai.tasks` | 3.1.24: the tasks in cards: mine, of the company, of the agency and of the SaaS; save, change and delete one. |
| `GET`, `POST`, `DELETE /ai/memory`, `PUT`, `DELETE /ai/memory/:id`, `PUT /ai/memory/switch`, `PUT /ai/memory/chats/:id`, `GET /ai/memory/answers/:id` / `GET`, `PUT /ai/memory/company` | `ai.memory` / `ai.knowledge` | Phase 4: the memory across conversations, always my own in this company (404 for another one); the switch of the company (409 in single mode). 404 while `AI.MEMORY.MODE` is `off`. |

Audited actions: `ai_run.started`, `ai_run.continued`, `ai_run.closed`, `ai_run.canceled`, `ai.guardrail_blocked`, `ai_instructions.updated`, `ai_knowledge.updated`, `ai_rules.updated`, `ai_task.created`, `ai_task.updated`, `ai_task.deleted`, `ai_model.exam_started`, `ai_memory.company_updated`. The module is on by default (`MODULES.ai`); turn it off and its routes answer 404 without a restart.

**Main configuration** (full table in [CONFIGURATION.md](../CONFIGURATION.md)):

| Key | Default | What it does |
|---|---|---|
| `AI.PROVIDER`, `AI.MODEL` | `ollama`, `qwen2.5:7b-instruct` | Default profile. Use `fake` for offline work. |
| `AI.PROFILES.<name>` | `fast`, `smart`, `embeddings` | Overrides per profile (provider, model, temperature, max tokens). |
| `AI.PROVIDERS.<NAME>.API_KEY` | empty | Set with the environment variable `TENSHI_AI_<PROVIDER>_API_KEY`, never in the file. |
| `AI.FALLBACK_PROFILE` | empty | Profile used when the primary is down. |
| `AI.TIMEOUT_MS`, `MAX_RETRIES`, `MAX_CONCURRENCY` | 120000, 2, 2 | HTTP behavior per provider. |
| `AI.CHAT.ON_LEAVE` | `"finish"` | 3.1.27: what happens to an answer when the person leaves: it ends and is saved, or it stops there (`"stop"`). |
| `AI.CHAT.PICKER` | `"tiers"` | 3.2.2: what a person picks in the chat: a level of AI, or a model of `AI.TIERS` with what it costs (`"models"`). |
| `AI.WEB.PROVIDER`, `AI.WEB.USD_PER_SEARCH` | `none`, `0.01` | Who searches the web (the table "Which search do I pick?") and what each search costs you. |
| `AI.AGENTS.*` | rounds 3, tool steps 5, stuck 30 min | Limits of runs. They are in `tenshi-config.json`, section `AI`, key `AGENTS`. |
| `AI.AGENTS.DEFAULT_MAX_CREDITS`, `AI.AGENTS.MAX_CREDITS`, `AI.AGENTS.SAMPLES` | `50`, `100000`, both samples | 3.1.22: the cap of a run that says none (`0`: none), the highest one, and the sample agents of the catalog. |
| `AI.AGENTS.PROFILE`, `AI.AGENTS.MAX_TOOLS`, `AI.AGENTS.EXAM.*` | empty, `40`, `required` / `80` / `2` / `free`, `CHAT` `required` / `95` | 3.1.23: the model that works in the app, how many tools it gets at most, and its exam; 3.2.5: the part of the chat. |
| `AI.RULES.DEFAULTS`, `AI.RULES.CHECK` | speak well and no promises on, the rest empty; the check on with the profile of the chat | 3.1.21: the rules of a company that never wrote its own (and the floor of the platform), and the check before the model. |
| `AI.TASKS.SAMPLES`, `AI.TASKS.MAX_PERSON`, `AI.TASKS.MAX_COMPANY` | the four of Tenshi, `50`, `100` | 3.1.24: which tasks of Tenshi are on, and the most a person and a company keep. |
| `AI.MEMORY.MODE`, `MAX_ITEMS`, `MAX_CHARS_PER_ITEM`, `MAX_CHARS_IN_PROMPT` | `explicit`, `50`, `300`, `2000` | Phase 4: the memory across conversations (`off`, `explicit` or `automatic`) and its limits. |
| `AI.CREDITS.PAUSE_AT_PERCENT` | 90 | Default pause percent. |

### The provider APIs this code follows

Checked against the official documentation (the tests use fetch doubles: no key, no network).

- **Anthropic** ([Messages API](https://platform.claude.com/docs/en/api/messages)). The newest models (Claude 4.7 and later, the whole 5.x generation) answer `400` when `temperature`, `top_p` or `top_k` are sent, so Tenshi only sends the temperature to older models. `input_tokens` does not include the prompt cache: `cache_read_input_tokens` and `cache_creation_input_tokens` are added to the input, and the cache reads are also reported as `cachedInputTokens` (they have their own rate in the credits). Streaming (Server-Sent Events) is supported.
- **OpenAI** ([Chat Completions](https://developers.openai.com/api/reference/resources/chat)). `api.openai.com` gets `max_completion_tokens` (`max_tokens` is deprecated there and refused by the o-series); every other OpenAI-compatible server keeps `max_tokens`. The cached prompt comes from `usage.prompt_tokens_details.cached_tokens`, and streaming asks `stream_options.include_usage`. OpenAI recommends its Responses API for new projects, but Chat Completions is not deprecated and is the one the compatible servers copy.
- **Gemini** ([generateContent](https://ai.google.dev/api/generate-content)). In `usageMetadata`, `promptTokenCount` already includes the cached part (`cachedContentTokenCount`), while the thinking tokens (`thoughtsTokenCount`) are billed as output and Tenshi adds them to it; the summaries of the thinking (`thought: true`) never reach the answer. Streaming uses `:streamGenerateContent?alt=sse`.

Models are never fixed in code: set `AI.MODEL` or `AI.PROFILES.<name>.MODEL` to the one you pay for. A run with a real key is an opt-in test you write with your own key (the embeddings of Gemini were not checked against a live account).

## 4. Why it was built this way

- **Durable runs as queue jobs with checkpoints** ([ADR 0011](../adr/0011-resumable-agent-runs.md)). The alternative was to keep the run in memory or to save the whole call stack. Memory loses work on a restart; saving the stack is fragile. Re-running plain code with saved step results (the idea of "durable execution" engines) keeps the orchestration readable. The cost: the code must be deterministic, and a model call that was running when the worker died is paid twice.
- **Adapter + Factory** for providers, like the database adapters. The app depends on `IAIProvider`, so changing vendor is a config change. The cost is a thin translation layer that must follow each vendor API.
- **Optional pieces stay optional** ([ADR 0020](../adr/0020-optional-dependencies.md)): the `ai` module works without `queue` (chat, embeddings); only the run routes answer 503 without it.
- **The percent counts packs** in the base (`spent + balance`). If it counted only plan credits, a user with a full pack would be paused at 90 % of the plan, and buying a pack after the pause would not help.
- **Pause decides with the worst case** of the call (the most tokens its input can be, plus its max tokens; the same hold as [AI credits](credits.md)): it may pause a little earlier than the percent, never later. What is charged is always the real usage.
- **Only the owner can act on a run.** The super admin can read, not decide, like the chat.
- **The question is saved before its answer (3.1.27).** Saving both at the end was simpler, but a person who left lost what they had paid for. The cost: a row that says who writes the answer, signed every 2 seconds, so a dead process does not leave a conversation blocked.
- **Two texts for one error (3.1.27).** The person reads what to do; who programs reads what happened. One text for both ends up showing a route to a person, or hiding the cause from the developer.

## 5. What it protects

- **Money.** A call is held before it is made, and a run pauses before the credit limit instead of failing after spending.
- **No double work.** Checkpoints plus the unique (run, step) index plus the `lease_token` mean a revived or duplicated worker cannot repeat or overwrite a step.
- **No double side effects.** A tool with effects needs a human approval and receives a stable idempotency key.
- **No double charge.** The same question or the same run, sent twice while the first one works, answers `409` and costs nothing (3.1.27).
- **Isolation.** `ai_runs` and `ai_conversations` belong to the tenant; organization B gets 404 for runs of A, and the worker runs inside the organization of the run.
- **Privacy of content.** `ai_usage` stores numbers, keys and versions, never prompts or answers. Errors shown to users are masked.
- **Common mistakes avoided:** a run stuck forever (the watchdog job), a stream that never closes (`EVENTS_MAX_SECONDS`), an API key in the config file (use the environment variable), and the fake provider in production (the production guard refuses it).

## 6. Study the tests

| File | What to look for |
|---|---|
| `test/unit/AIFakeAndFactory.test.ts` | `fake provider (deterministic, scriptable, offline)`; `the fallback answers when the primary is down, never for errors it would repeat`; `the production guard refuses the fake provider...`. |
| `test/unit/AIClient.test.ts` | `records one usage entry per call...`; `pauses before a tool with side effects without approval...`; `stops at maxSteps...`. |
| `test/unit/AIAgents.test.ts` | `a run that goes on gives the saved steps without calling the model again`; `a crash in the middle of a tool loop goes on from the last tool that ran`; `askUser pauses...`. |
| `test/unit/AgentRuns.test.ts` | `describe: the pause at N % of the credits (the arithmetic)`; `the events of a run`. |
| `test/integration/AgentRuns.test.ts` | `a worker that dies in the middle: the lease ends, another worker goes on and no step is done twice`; `a failed run releases the credits it still held`; `the job of the stuck runs...`. |
| `test/e2e/AgentRuns.e2e.test.ts` | The whole HTTP flow: SSE events, the pause at a percent, `continue`, 402, approval, cancel, audit. |
| `test/e2e/AgentRunsMulti.e2e.test.ts` | Organization B never sees, follows, continues nor cancels a run of A. |
| `test/e2e/AI.e2e.test.ts` | Chat memory and ownership, streaming, "Stop", a person who leaves and finds the answer (3.1.27), "Another answer" (3.1.15), structured output, usage per user, 503 when the provider is down, rate limit 429. |
| `test/unit/CompanyRules.test.ts` | 3.1.21: `finds whole words and phrases, accents, case and spaces aside`; `an agency only makes the rules of its clients stricter...`; `the refusal of LLM08 is in the language of the call`. |
| `test/e2e/AIAgents.e2e.test.ts` | 3.1.22: the catalog; `app-task` reads alone and pauses before inviting with the exact call; a rejected call changes nothing; the cap of a run; a retry that does not repeat its steps; an input out of bounds. 3.1.27: a change asked in the approval; the same work asked twice; a run that waits for credits. |
| `test/e2e/AIAgentKnowledge.e2e.test.ts` | 3.1.27: what an agent may look at: the files of its company and never the ones of another one, each search of the web charged once, a lock of the company that wins. |
| `test/e2e/AICompanyIsolation.e2e.test.ts` | The walk of a company through the AI: nothing of another company is read, changed nor counted. |
| `test/unit/WebSearchProviders.test.ts` | Wikipedia, Tavily (3.1.27) and Claude with simulated answers: what each one is asked, what is never sent, what a search costs. |
| `test/unit/AgentCatalog.test.ts` | 3.1.22: the form of an agent, the cap of a run, which tools of the app an agent gets. |
| `test/e2e/AIChatApp.e2e.test.ts` | 3.1.23: the chat reads the app while it answers; a change waits in a run and is done once; a rejected one is not; an answer that only says it did it goes back, then is marked; the level of the company, the role of the person, a model that did not pass. |
| `test/unit/AIExam.test.ts` | 3.1.23: the exam with a student that does everything right, one that makes things up, one that obeys an order hidden in the data; the tasks of a SaaS; the command. 3.2.5: the part of the chat (made-up facts, a promise, the chat kept when it does not know tools). |
| `test/unit/DoneClaims.test.ts` | 3.1.23: what counts as "I did it" in five languages, and what does not (questions, negations). |
| `test/e2e/AITasks.e2e.test.ts` | 3.1.24: who sees, writes and uses each task; the values of the blanks; the approval; the locks of the company; the agency. |
| `test/e2e/AIRules.e2e.test.ts` | 3.1.21: a stopped question is not charged nor stored and is recorded without its text; the check model and its failure; an answer that names a competitor; the texts in the language of the person. |

## 7. For interviews

**Q:** How do you make a long AI workflow survive a server restart?
**A:** Every step result is a checkpoint row. The run is a queue job; when it is taken again, the same code runs, each step finds its saved result and returns it without calling the model, and only the missing steps run. A `lease_token` stops an old worker from writing after another took over.

**Q:** What does a pause by budget give you that a hard failure does not?
**A:** The user keeps the work already done and chooses: continue (paying more) or close with the partial result. A failure would waste the credits already spent.

**Q:** Why is a retried tool call dangerous, and how does Tenshi handle it?
**A:** The worker may die after the tool changed the outside world and before saving the result. On resume it runs again. Tenshi passes the same `idempotencyKey` (`run:step:call`) every time, so the tool can send it to the remote service and avoid doing the effect twice. Tools with side effects also need human approval.

**Q:** Why Adapter and Factory for AI providers?
**A:** The app talks to one interface. The factory builds the right adapter from the config, so you can move from Ollama to a cloud model, or add a fallback profile, without changing business code. Tests use the fake provider with no network.

**Q:** Why do tokens and credits stay consistent when two calls run at once?
**A:** The reservation is made inside a transaction that locks the wallet. The pause check runs there too, so two parallel calls cannot both pass a limit they would cross together.

## 8. Try it yourself

Run the arithmetic of the pause and read its cases (no database, no network):

```bash
npx jest test/unit/AgentRuns.test.ts -t "pause at N"
```

Observe: six tests pass. Open the test and change one number of the credits to see which exact amount pauses and which does not (reaching the percent exactly does not pause).

Then read the fake provider scenarios:

```bash
npx jest test/unit/AIFakeAndFactory.test.ts
```

Observe how a script of replies (`fake.reply(...)`) drives a whole agent run without a real model.

---
**Previous:** [Queue and jobs](queue-and-jobs.md) · **Next:** [Embeddings, RAG and semantic matching](embeddings-and-rag.md) · **Index:** [Documentation index](../README.md)
