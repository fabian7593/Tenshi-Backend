---
name: tenshi-ai-setup
description: Set the AI of a Tenshi project, whether it has AI at all, its pieces, what it may use (files, model, web), its rules (topic, competitors, forbidden topics), which models for each level, who pays the AI and what happens when the credits run out, what a free plan or a trial may use, the margins, the caps and the privacy. Use when the user wants to add, change or turn off the AI, choose models or providers, or does not know how to charge the AI. Interviews one question at a time and writes the configuration with `npm run tenshi config set` (no secrets, no SQL).
---

# Set the AI of a project

The guide is `docs/en/modules/ai-and-agents.md` ("Turning the pieces on and off" and its «Which one do I choose?» tables); how
to charge it, `docs/en/SAAS-MODELS.md` (4.8). Plans and packs are the skill `tenshi-billing-setup`.

## Rules (always)

1. **Script first.** `npm run tenshi config set` writes the configuration (values are JSON); never edit `tenshi-config*.json` by hand.
2. **Never a secret.** The keys of the paid providers go in `.env` (`TENSHI_AI_<PROVIDER>_API_KEY`), written by the user.
3. **Never delete data.** A piece turned off is hidden; its tables stay.
4. **One question at a time**, in the user's language, with your recommendation, why, and a «Which one do I choose?» example.
   Skip what they said; to "I don't know", choose the recommendation.
5. **The code validates the combinations:** never write one `npm run tenshi config check` warns about; explain it and ask again.
6. **No paid run.** Tests use the provider `fake`; a real try, the local model.
7. **Use the aliases** (`@TenshiJS/*`, `@modules/*`, `@entity/*`, `@index/*`) if you write code.

## Steps

1. **See what there is:** `npm run tenshi config get -- MODULES AI.FEATURES AI.PLAN_FEATURES AI.KNOWLEDGE AI.WEB AI.RULES AI.FREE_PLAN_PAID_MODELS AI.TIERS AI.CHAT AI.MEMORY CREDITS`.
2. **Ask, in this order.** If the first answer is "no" or "later", stop after writing it.
   1. **Does the project use AI?** "No" or "later": `MODULES.ai=false` (and `rag`, `embeddings`, `vector`, `prompts`).
   2. **What does the AI do?** Recommend all (free while unused): the chat (`AI.FEATURES.CHAT`), the sources (`MODULES.rag`;
      by meaning with `MODULES.embeddings` and `MODULES.vector`), `ATTACHMENTS`, `AGENTS`, `COMPLETE`, `SEARCH`, `SHARE`, `FEEDBACK`, `INSTRUCTIONS`, `TASKS`.
   3. **What may the AI use?** For a new company (`AI.KNOWLEDGE.DEFAULTS.<SOURCES|GENERAL|WEB|APP>`): `MODE` `off`, `on` or
      `choice`, and `DEFAULT`. Recommend `choice`, on but the web, which sends the question out (`AI.WEB.PROVIDER`: `tavily`
      free up to a limit, `claude` paid, `wikipedia` free). The app (`AI.KNOWLEDGE.DEFAULTS.APP.LEVEL`): `read` or `approve` (recommended).
   4. **Which model works in the app?** `AI.AGENTS.PROFILE`: empty (the chat's) or a stronger one. Show
      `npm run ai:exam -- --profile=<name>`: under `AI.AGENTS.EXAM.MIN_PERCENT` (80) it only talks.
   5. **The rules of the AI?** `AI.RULES.DEFAULTS` (recommended), for a company without its own; its `FORBIDDEN_TOPICS` and
      `BLOCKED_WORDS` apply in every company. `AI.RULES.CHECK.PROFILE` picks the model that checks.
   6. **Which models?** A list per level (`AI.TIERS`): local (Ollama), OpenAI, Anthropic or Gemini, in order. Recommend local in
      standard, a paid one in advanced (with its price). `AI.CONTEXT_TOKENS` sets when a long conversation is summarized.
   7. **What does a person pick in the chat?** `AI.CHAT.PICKER`: `tiers` (recommended: standard or advanced) or `models` (with
      their cost: ×1, ×4); a `LABEL` per profile. Advanced = the plan feature `ai_advanced`.
   8. **Pieces only in some plans?** `AI.PLAN_FEATURES` (plan features `ai_<piece>`): with paid plans
      `["agents","complete","share"]`; `[]` = all in every plan.
   9. **Who pays the AI?** Credits of the plan, packs, or both (recommended). `MODULES.credits=true`.
   10. **When the credits run out?** Packs, an automatic pack (`CREDITS.AUTO_TOP_UP.ENABLED`, recommended with packs) or paying
      later with a cap (`CREDITS.OVERAGE.ENABLED`).
   11. **Is what is left kept?** `CREDITS.ROLLOVER`; months a pack lasts: `CREDITS.PACK_EXPIRY_MONTHS`.
   12. **Paid models in a free plan with packs?** `AI.FREE_PLAN_PAID_MODELS`: `packs` (recommended) or `never`.
   13. **AI in the trial?** Only the free models (`CREDITS.TRIAL_AI_BUDGET_USD=0`, recommended) or a budget in dollars.
   14. **Never at a loss:** `AI.MARGIN.MIN_PERCENT`, `AI.MARGIN.PLAN_MAX_PERCENT` (defaults).
   15. **Caps:** `CREDITS.CAPS.ENABLED=true`: each owner caps the company, a role or a person.
   16. **Sources by plan:** the limits `rag.documents` and `rag.storage_mb` (skill `tenshi-billing-setup`).
   17. **Privacy:** all in the server (local model, embeddings) or texts may go to providers.
   18. **Memory between conversations?** `AI.MEMORY.MODE`: `off` (health, legal), `explicit` (recommended: only what the
      person asks) or `automatic` (a small call per answer, in credits).
   19. **A chat for the customers of each company?** (needs `rag`) Yes when they serve the public (B2B2C: restaurants, clinics):
      `MODULES.customer_chat=true`; with paid plans the feature `customer_chat`. Guide `docs/en/modules/customer-chat.md`.
3. **Show the proposal as a table** (question, answer, keys and values) and ask for a clear yes.
4. **Write it** with `--dry-run` first, then without it:
   `npm run tenshi config set -- AI.FEATURES.AGENTS=true AI.PLAN_FEATURES=["agents","complete","share"] --dry-run`.
   Then `npm run tenshi config check`: no warning about the AI may stay.
5. **Finish** with the skill `tenshi-verify` (no restart needed). Left:
   - plans with `ai_advanced` and `ai_<piece>`, their credits and packs: skill `tenshi-billing-setup`;
   - the keys of the paid providers in `.env`, written by the user;
   - the screens read `GET /ai/features` and hide what is off: the skills of the web project.
