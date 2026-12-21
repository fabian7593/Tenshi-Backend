# Prompts and evals

> **Modules covered:** `prompts` (the registry and its admin routes), with the evals of `ai` (`tenshi/ai/evals`, `npm run evals`)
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

A **prompt** is the text that tells a model how to behave. In a real product you change it often, and a small change can make answers better or worse. If the prompt is a string inside the code, every change is a deploy and nobody can say which wording produced which answer.

The **registry** stores each prompt as **versions** in the database: you create a draft, publish it, test it on a percentage of users (**A/B**), switch to it, or go back in one step (**rollback**). Every AI call records the version it used. **Evals** are the other half: a file of example cases with the expected answers, and a command that scores a prompt version on them, so you change a prompt with numbers, not feelings.

## 2. A small, complete example

All responses are real. The admin role manages prompts; changing which version is live needs the separate permission `prompts.publish`.

**Step 1: create a prompt and its first draft.** A template uses `{{name}}` (the value is escaped, because it may come from a user) and `{{{company}}}` (raw: a value that your code controls).

```bash
curl -X POST http://localhost:3000/prompts \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "key": "support.reply", "description": "Reply of the support assistant" }'

curl -X POST http://localhost:3000/prompts/support.reply/versions \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "template": "You help {{name}} of {{{company}}}. Be brief.", "temperature": 0.2, "notes": "First version" }'
```

The second call answers (the draft):

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 39,
    "version": 1,
    "status": "draft",
    "source": "admin",
    "template": "You help {{name}} of {{{company}}}. Be brief.",
    "variables": [ { "name": "name", "raw": false }, { "name": "company", "raw": true } ],
    "model": null,
    "temperature": 0.2,
    "output_schema": null,
    "notes": "First version",
    "content_hash": "a94ff6191e7ce0d43d3aab06254ad07c9ebc31ced8238034639ffbe9d5e629c9",
    "created_by": "055b5498-d1c3-4b9f-8b7b-211cd8625d51",
    "published_by": null,
    "published_date": null,
    "created_date": "2026-11-30T00:23:28.000Z",
    "updated_date": null
  },
  "info": "The draft was created: publish it with POST /prompts/:key/versions/:version/publish"
}
```

| Field | Meaning |
|---|---|
| `version` | 1, 2, 3... per prompt. |
| `status` | `draft` (editable), `published` (frozen) or `archived`. |
| `source` | `admin` (made by a person) or `seed` (read from a file). |
| `variables` | Found in the template. `raw: true` for `{{{x}}}`. |
| `output_schema` | Optional JSON Schema when the prompt must answer JSON. |
| `content_hash` | SHA-256 of the content: the integrity check (section 3). |
| `created_by_name`, `published_by_name` | Only in `GET /prompts/:key` (3.2.3): who wrote it and who published it, by name. `null` for Tenshi itself or an account without a name. |

**Step 2: publish it.** `POST /prompts/support.reply/versions/1/publish` makes it the active version (`"active_version": 1`, `"previous_version": null`). From now on it is frozen. Trying to change it:

```bash
curl -X PUT http://localhost:3000/prompts/support.reply/versions/1 ... -d '{ "template": "Changed" }'
```

```json
{
  "status": { "id": 17, "message": "Conflict", "http_code": 409 },
  "data": null,
  "info": "The version 1 of \"support.reply\" is published: a published version is never edited, create a new version"
}
```

**Step 3: a second version, tested on 25 % of users.** Publish it with `{ "activate": false }` (published but not live), then start the experiment:

```bash
curl -X PUT http://localhost:3000/prompts/support.reply/experiment \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "version": 2, "percent": 25 }'
```

```json
{
  "data": {
    "key": "support.reply",
    "active_version": 1,
    "previous_version": null,
    "experiment": { "version": 2, "percent": 25, "flag": null },
    "versions": [ { "version": 2, "status": "published", "...": "..." }, { "version": 1, "status": "published", "...": "..." } ]
  },
  "info": "The A/B test started"
}
```

How many users get version 2? A real count over 100 users, calling the registry twice for each:

```json
{ "of_100_users": { "active": 74, "experiment": 26 }, "same_user_same_version": true }
```

About 25, and **the same user always gets the same version** (the bucket comes from a hash of the prompt key and the user, like the feature flags).

**Step 4: switch and go back.** `POST /prompts/support.reply/activate` with `{ "version": 2 }` gives `active_version: 2, previous_version: 1` and ends the experiment. `POST /prompts/support.reply/rollback` gives `active_version: 1, previous_version: null`: back in one step.

**Step 5: see the final text without calling a model.** `POST /prompts/support.reply/render` with `{ "variables": { "name": "<Owner> & co", "company": "THE BAKERY" } }`:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "key": "support.reply",
    "version": 1,
    "variant": "active",
    "origin": "database",
    "text": "You help &lt;Owner&gt; &amp; co of THE BAKERY. Be brief.",
    "model": null,
    "temperature": 0.2,
    "output_schema": null
  },
  "info": "The prompt was rendered (no model was called)"
}
```

`{{name}}` was escaped (`&lt;Owner&gt;`), `{{{company}}}` went as it is. A missing variable is a clear 400, never an empty hole:

```json
{ "status": { "id": 6, "message": "Validations Error", "http_code": 400 }, "data": null, "info": "The prompt needs a value for: company" }
```

**Step 6: evals, two versions on the same cases.** A dataset is a JSON file (`evals/priority.json`) with the prompt to test, the metrics and the cases:

```json
{
  "name": "priority",
  "prompt": "support.classify",
  "min_cases": 10,
  "metrics": [ { "name": "priority", "type": "exact", "field": "priority", "threshold": 0.8 } ],
  "cases": [
    { "id": "a1", "input": "Urgent: pay the bill", "expected": { "priority": "high" } },
    { "id": "b1", "input": "Water the plants", "expected": { "priority": "low" } }
  ]
}
```

(There are ten cases in the real run: five urgent, five calm.) Running version 1 alone in CI mode:

```bash
npm run evals -- priority --ci --version=1
```

```
Dataset priority (10 cases, at least 10 to conclude): prompt support.classify v1 (database)
  priority (exact): 60.0% [30.0% .. 90.0%] n=10 threshold 80.0% -> fail
Result: FAILED
```

The process exits with code 1. Now version 2 against version 1, on the same cases:

```bash
npm run evals -- priority --ci --version=2 --compare --baseline=1
```

```
Dataset priority (10 cases, at least 10 to conclude): prompt support.classify v2 (database)
  priority (exact): 100.0% [100.0% .. 100.0%] n=10 threshold 80.0% -> pass
Comparison: v2 against v1
  priority: +40.0 pts [10.0% .. 70.0%] n=10 -> better
Result: PASSED
```

| Part | Meaning |
|---|---|
| `[60.0% .. 90.0%]` | A bootstrap confidence interval (95 %): with 10 cases the real score is anywhere in that range. |
| `n=10` | Cases scored. Fewer than `min_cases` gives `insufficient data`, never a pass. |
| `threshold 80.0% -> fail` | In `--ci` the process fails if the mean is under the threshold. |
| `+40.0 pts [10.0% .. 70.0%] -> better` | The **paired** difference per case and its interval. `better` only when the whole interval is above 0. |

(Here the model was a scripted fake, so the numbers show how the report reads, not the quality of a real model.)

## 3. How it works inside

**Prompt lifecycle**

```mermaid
stateDiagram-v2
    [*] --> draft: POST versions
    draft --> draft: PUT version (edit)
    draft --> published: publish
    published --> archived: archive
    note right of published: never edited
    published --> published: activate / A-B / rollback change which one is live
```

1. **Files first (version 0).** Prompts live as Markdown files with a frontmatter (`key`, `description`, `model`, `temperature`, `notes`, `output_schema`): the ones of Tenshi in `tenshi/ai/prompts/seeds/` and yours in the folders of `AI.PROMPTS.SEED_DIRS` (default `src/prompts`). Without the module `prompts` (or without a database: unit tests, CI, scripts) the registry just reads the files as version 0.
2. **Seeding at start.** With the module on, each start reads the files: a new key becomes version 1, published and active; the same content (by hash) does nothing; new content becomes a new version, active only if the file still manages that prompt (its active version came from a seed and there is no A/B), otherwise a **draft** for the admin. It never overwrites a published version. Seeds are not audited (git is their history).
3. **Admin routes** (`/prompts`, role module `AI_PROMPT`, permissions `ai_prompt.create|update|get_by_id|get_all`; `prompts.publish` for publish, activate, rollback and A/B). Every change is a transaction with the row locked, audited, and clears the cache in every process (`AI.PROMPTS.CACHE_SECONDS`, 30).
4. **Using it in code:**

```ts
const prompt = await prompts.get("support.reply").render({ name, company }, { userId });
const answer = await ai.chat(prompt.toRequest(userMessage), prompt.context({ purpose: "support", userId }));
```

`prompt.context(...)` puts `{ key, version }` into the call, so `ai_usage.prompt_key / prompt_version` and `ai_run_steps` record which version answered. A run of agents picks the version once, saves it in the checkpoint, and keeps it if the run is paused and resumed even after the admin activated another one (see [AI and agents](ai-and-agents.md)).
5. **Templates.** `{{x}}` escapes (`& < >` as entities, no invisible or control characters, no role markers) because it may be user text; `{{{x}}}` is raw, for values your code controls. A missing variable is an error that names it; extra values are ignored. A template with something that looks like a secret is rejected.
6. **A/B.** `PUT /prompts/:key/experiment { version, percent }` or `{ version, flag }` (the targeting of a feature flag: roles, users, plans). The user (or the run) is the subject of a stable hash, so the same person always sees the same version. `DELETE /prompts/:key/experiment` ends it. Activating or rolling back also ends it. Without a user or run the call decides alone.
7. **Rollback** is one step: the previous version becomes active and `previous_version` is cleared, so two rollbacks in a row do not bring back the bad version.
8. **Integrity hash.** Each version has `content_hash` (SHA-256 of the content). If a row was edited directly in the database, its hash no longer matches: the registry refuses it (fails closed) and writes the security event `ai_prompt.integrity_failed`, instead of sending a poisoned prompt (OWASP LLM05, see [Guardrails](guardrails.md)).

**Evals** (`tenshi/ai/evals`):

- **Dataset:** a JSON file in `AI.EVALS.DIR` (default `evals/`) or any path. The sample is `evals/ai.task_extractor.json`.
- **Metrics:** `exact` (a field or the whole answer), `contains` (a fraction or all), `schema` (the **first** attempt, no retries: it measures the model, not the safety net), `similarity` (embeddings if available, otherwise word cosine), `judge`, `precision_at_k`, `auc`. Each gives a mean and a **bootstrap interval** with a fixed seed (`AI.EVALS.BOOTSTRAP_SAMPLES` 1000, `CONFIDENCE` 0.95, `SEED` 42), so the same data gives the same report.
- **LLM judge:** the `evals.judge` prompt scores 0 to 10 with a rubric and must **quote** the answer it judges; the code checks that every quote is really in the answer. A verdict with invented evidence gets one more chance; if it still invents, it counts as 0 (`verified: false`).
- **Compare** (`--compare`): pairs the cases of two versions, takes the mean difference and its interval, and says `better`, `equal`, `worse` or `insufficient_data`. By default the baseline is the active version (or the previous one when you test the active one). It needs the module `prompts` and the database; without `--version`/`--compare` it uses the seed file and no database.
- **CLI:** `npm run evals -- <dataset> [--ci] [--version=N] [--compare] [--baseline=M] [--out=report.json]`. With `--ci` the exit code is 1 if a metric is under its threshold, has too few cases, or the comparison is `worse`. The evals use the AI profiles of the configuration: in a pipeline set `TENSHI__AI__PROVIDER=fake` (no network, no cost) to check the plumbing, or a real provider to measure a real model.

**Configuration:** `AI.PROMPTS.SEED_DIRS` (`["src/prompts"]`), `AI.PROMPTS.CACHE_SECONDS` (30), `AI.EVALS.{DIR "evals", MIN_CASES 10, BOOTSTRAP_SAMPLES 1000, CONFIDENCE 0.95, SEED 42}`, `MODULES.prompts`. See [CONFIGURATION.md](../CONFIGURATION.md). Turn the module off and its routes answer 404 (data stays) and the code keeps using the files.

## 4. Why it was built this way

- **A prompt registry with versions and A/B** ([ADR 0013](../adr/0013-prompt-registry-and-ab-testing.md)). The alternative was prompts as constants (every change is a release, no history, no measurement). The cost: a table, a cache with cluster invalidation, and the discipline of "published versions never change".
- **A/B by user (or run), not by random request.** The same person always sees the same wording: stable experience and clean analysis. For a run of agents the run id is the subject, so all its steps use the same version.
- **Separate permission to publish.** `prompts.publish` is apart from `ai_prompt.*`: whoever writes drafts cannot change what users get.
- **Files in git, versions in the database.** Developers change a file and it is used after the start; admins change live behavior without a deploy. If an admin published their own, the file becomes a draft instead of overwriting it.
- **Datasets as files.** They live with the code that they check, work in CI without a database, and the report carries the SHA-256 of the file, so you know which data was measured.
- **Intervals, not single numbers.** With 10 cases, 60 % and 100 % could be luck. The interval and `min_cases` prevent declaring a winner from noise.
- **Judge must quote.** A judge that can say anything is itself a source of misinformation (OWASP LLM07).
- **Cost accepted:** evals with a real model cost tokens (they run through `AIClient` and its accounting), and small datasets give wide intervals.

## 5. What it protects

- **Reproducibility:** you can say which prompt version produced a given answer (`ai_usage`, run steps).
- **Safe changes:** drafts do not affect users; an A/B limits the damage of a bad prompt to a percentage; rollback is one call.
- **No silent tampering:** published versions are immutable; a row edited outside Tenshi is detected by its hash and audited.
- **No secrets in prompts:** a template or file that contains a key is rejected, and `{{x}}` escaping stops user text from passing as instructions or system markers.
- **Who can change what:** writing, publishing and A/B are separate permissions and everything is audited.
- **Regressions:** `--ci` fails a pipeline when a prompt change gets worse.

## 6. Study the tests

| File | What to look for |
|---|---|
| `test/unit/Prompts.test.ts` | `finds the variables, escaped {{x}} and raw {{{x}}}`; `render: a missing variable is an error that names it`; `a row whose content does not match its hash is not intact (OWASP LLM05)`; `describe: A/B: which users get the version B`. |
| `test/unit/PromptsParts.test.ts` | The readers of the admin routes and the files with model and temperature. |
| `test/integration/Prompts.test.ts` | `the seeds are idempotent and never replace a published version`; `a published version is never edited; a draft is...`; `A/B: a percent of the users gets the version B, always the same; a flag; and the rollback in one step`; `OWASP LLM05: a version changed in the database outside Tenshi is refused and audited as a security event`; `a step of a run records the version of its prompt, and a step that goes on keeps it`. |
| `test/e2e/Prompts.e2e.test.ts` | `an admin creates a prompt and its draft, publishes it, and a published version is never edited`; `A/B test, activate, rollback, archive and render`; `the module turned off answers 404...`. |
| `test/unit/Evals.test.ts` | `describe: statistics` (seeded bootstrap, AUC); `fewer scored cases than min_cases: "insufficient_data", never a pass`; `describe: the judge` (`a verdict with invented quotes gets one more chance...`); `describe: comparison of two versions`; `the CI mode fails when a metric is below its threshold...`. |

## 7. For interviews

**Q:** Why version prompts in a database instead of keeping them in code?
**A:** Prompts change more often than code and affect quality. With versions you can publish without a deploy, test a new one on a percentage of users, roll back in one step, and know exactly which version produced each answer. Tenshi still keeps seed files in git for developers.

**Q:** How do you A/B test a prompt fairly?
**A:** Assign by a stable hash of the prompt key and the user, so each person always sees the same version, then compare metrics per version. For an agent run, the run is the subject so all steps use one version.

**Q:** What does a confidence interval add to an eval result?
**A:** With few cases a score of 60 % versus 100 % could be luck. Tenshi reports a bootstrap interval, requires a minimum number of cases, and calls version B "better" only when the interval of the paired difference is entirely above zero.

**Q:** How do you protect against a tampered prompt?
**A:** Published versions are immutable through the API, each has a SHA-256 `content_hash`, and the registry refuses (and audits as a security event) a row whose content does not match, so a direct database edit cannot silently change the model's behavior.

**Q:** Why must the LLM judge quote the answer?
**A:** A judge can hallucinate evidence. The code verifies each quote is in the answer; invented evidence is retried once and then counted as a score of 0.

## 8. Try it yourself

Run the sample dataset with the fake provider (no network, no cost, no database):

```bash
# Linux / macOS
TENSHI__AI__PROVIDER=fake npm run evals -- ai.task_extractor
# PowerShell
$env:TENSHI__AI__PROVIDER='fake'; npm run evals -- ai.task_extractor
```

Observe, with the real output of that run:

```
Dataset ai.task_extractor (10 cases, at least 10 to conclude): prompt ai.task_extractor v0 (file)
  valid_json (schema): 100.0% [100.0% .. 100.0%] n=10 threshold 100.0% -> pass
  priority (exact): 20.0% [0.0% .. 50.0%] n=10 -> reported
  due_date (exact): 40.0% [10.0% .. 70.0%] n=10 -> reported
  title_words (contains): 0.0% [0.0% .. 0.0%] n=10 -> reported
Result: PASSED
```

The fake model answers the simplest object that fits the schema: it is always valid JSON (100 %) but it understands nothing (priority 20 %). That is exactly the difference the metrics measure. Now add `--ci`: it still passes, because only `valid_json` has a threshold. Add `"threshold": 0.8` to `priority` in `evals/ai.task_extractor.json` and run again: the exit code becomes 1 (undo the edit afterwards with `git checkout evals/ai.task_extractor.json`). Then read the tests `the CI mode fails when a metric is below its threshold, and passes when every one is above` in `test/unit/Evals.test.ts`.

---
**Previous:** [MCP: server and client](mcp.md) · **Next:** [Reports and dashboards](reports.md) · **Index:** [Documentation index](../README.md)
