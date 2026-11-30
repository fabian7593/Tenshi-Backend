# 0013. A versioned prompt registry with A/B testing

**Status:** accepted

## Context

System prompts were strings in the configuration or in code. Changing one needed a deploy, there was no history, no way to roll back, no way to compare two versions, and a prompt edited directly in the database could poison the model (OWASP LLM04, data and model poisoning).

## Decision

- Prompts live in a **registry** (`prompts.get("support.reply")`): **files** (`*.md` in `AI.PROMPTS.SEED_DIRS`, default `src/prompts`, plus the framework's seeds) and, with the `prompts` module on, **versions in the database**.
- A published version **never changes**. Publishing creates a new version; **rollback** returns to the previous one (one step: `previous_version_id` is cleared afterwards, so two rollbacks do not bring the bad version back).
- **Seeds activate only while the file manages the prompt.** A developer changes the file and it is used at the next start; if an admin published their own version, the file stays as a draft. Seeds are not audited (git is their history).
- **Integrity by hash:** a row edited by hand is refused (fail closed), and audited once per version and process.
- **A/B by subject, not by random request:** the same user always sees the same version (stable experience, clean analysis), using a hash that matches the feature-flag targeting. An agent run uses its id as the subject, so all its steps use one version, pinned in the checkpoint. The percentage lives in the database and changes live.
- `{{x}}` **escapes** its value, `{{{x}}}` does not: by default every value is treated as user input.
- A separate permission **`prompts.publish`** exists: who writes drafts does not change what users get.
- Evals (`npm run evals`) run datasets stored in files, usable in CI without a database.

## Alternatives considered

- **Prompts in configuration.** No versions, no A/B, secrets-style reload only.
- **Random choice per request.** Noisy results and a confusing user experience.
- **A third-party prompt management service.** Another dependency and data leaving the system.

## Consequences

- An extra lookup and a hash check per prompt use (cached by version).
- Without a user or subject, A/B decides at random for that call.
- `AI.PROMPTS.SEED_DIRS` is read once per process.

## Related guides and tests

- [Prompts and evals](../modules/prompts-and-evals.md), [Guardrails](../modules/guardrails.md), [AI and agents](../modules/ai-and-agents.md)
- `test/unit/Prompts.test.ts`, `test/integration/Prompts.test.ts`, `test/e2e/Prompts.e2e.test.ts`
