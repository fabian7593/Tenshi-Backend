---
name: tenshi-ai-setup
description: Set the AI of a Tenshi project, whether it has AI at all, which pieces (chat, sources, attachments, agents, complete with AI, search, sharing), what the AI may use (the files, the general knowledge of the model, the web), which models for each level, who pays the AI and what happens when the credits run out, what a free plan or a trial may use, the margins that keep it from losing money, the caps and the privacy. Use when the user wants to add, change or turn off the AI, choose models or providers, or does not know how to charge the AI. Interviews one question at a time and writes the configuration with `npm run tenshi config set` (no secrets, no SQL).
---

# Set the AI of a project

The guide is `docs/en/modules/ai-and-agents.md` ("Turning the pieces on and off" and its «Which one do I choose?» tables); how
to charge it, `docs/en/SAAS-MODELS.md` (4.8). Plans and packs are the skill `tenshi-billing-setup`.

## Rules (always)

1. **Script first.** `npm run tenshi config set` writes the configuration (values are JSON); never edit `tenshi-config*.json` by hand.
2. **Never a secret.** The keys of the paid providers go in `.env` (`TENSHI_AI_<PROVIDER>_API_KEY`), written by the user.
3. **Never delete data.** A piece turned off is hidden: its tables stay.
4. **One question at a time**, in the language of the user, with your recommendation, why, and a «Which one do I choose?» line
   with an example. Skip what they already said; to "I don't know", choose the recommendation.
5. **The code validates the combinations:** never write one `npm run tenshi config check` warns about; explain it and ask again.
6. **No paid run.** Tests use the provider `fake`; a real try uses the local model.
7. **Use the aliases** (`@TenshiJS/*`, `@modules/*`, `@entity/*`, `@index/*`) if you write code.

## Steps

1. **See what there is:** `npm run tenshi config get -- MODULES AI.FEATURES AI.PLAN_FEATURES AI.KNOWLEDGE AI.WEB AI.FREE_PLAN_PAID_MODELS AI.TIERS CREDITS`.
2. **Ask, in this order.** If the first answer is "no" or "later", stop after writing it.
   1. **Does the project use AI?** "No" or "later": `MODULES.ai=false` (and `rag`, `embeddings`, `vector`, `prompts`).
   2. **What does the AI do?** Recommend all (they cost nothing while unused): the chat (`AI.FEATURES.CHAT`; attachments,
      sharing and "useful / not useful" live in it), the sources (`MODULES.rag`; search by meaning needs `MODULES.embeddings`
      and `MODULES.vector`, else it works by words), `ATTACHMENTS`, `AGENTS`, `COMPLETE`, `SEARCH`, `SHARE`, `FEEDBACK`,
      `INSTRUCTIONS` (what the company and each person tell the chat; their size is `AI.INSTRUCTIONS.*`).
   3. **What may the AI use?** For the files, the general knowledge of the model and the web, the default of a company that
      never chose (`AI.KNOWLEDGE.DEFAULTS.<SOURCES|GENERAL|WEB>`): `MODE` `off`, `on` or `choice` (each person chooses) and
      `DEFAULT` (on to start). Recommend "files first": sources and general `choice`/`true`, web `choice`/`false`. The web
      needs a search server (`AI.WEB.PROVIDER=searxng`, `AI.WEB.BASE_URL`; `none` hides it; `AI.FEATURES.WEB`), costs the
      credit action `ai.web_search`, and sends the question to the search engines: say so. `web` in `AI.PLAN_FEATURES` sells
      it by plan. With search by meaning, `AI.RAG.MIN_SIMILARITY` (0.35) keeps the passages that do not fit out of the answer.
   4. **Which models?** A list per level (`AI.TIERS`, standard and advanced): the local model (Ollama), OpenAI, Anthropic or
      Gemini, several in order. Recommend the local one in standard, a paid one in advanced; each paid one needs its price.
      The window of each model (`AI.CONTEXT_TOKENS`, or `AI.PROFILES.<name>.CONTEXT_TOKENS`) sets when a long conversation is
      summarized; for Ollama it is sent as `num_ctx`.
   5. **The names of the levels:** «IA estándar» and «IA avanzada»; the advanced one is the plan feature `ai_advanced`.
   6. **Which pieces must a plan include?** `AI.PLAN_FEATURES`, any of `attachments`, `agents`, `complete`, `search`, `share`,
      `instructions`, `web`
      (the plan features `ai_<piece>`). With paid plans recommend `["agents","complete","share"]`; `[]` = every plan gets all.
   7. **Who pays the AI?** The credits of the plan, packs apart, or both (recommended). `MODULES.credits=true`.
   8. **When the credits run out?** Packs, an automatic pack (`CREDITS.AUTO_TOP_UP.ENABLED`) or paying at the end of the month
      with a cap (`CREDITS.OVERAGE.ENABLED`). Recommend packs plus the automatic one.
   9. **Is what is left kept?** `CREDITS.ROLLOVER` and the months a pack lasts (`CREDITS.PACK_EXPIRY_MONTHS`).
   10. **A free plan with packs: the paid models?** `AI.FREE_PLAN_PAID_MODELS`: `packs` (recommended: only with the credits it
      bought; the free ones pay only the models that cost nothing) or `never`.
   11. **Does the trial bring AI?** Only the free models (`CREDITS.TRIAL_AI_BUDGET_USD=0`, recommended) or a budget in dollars.
   12. **Never at a loss:** `AI.MARGIN.MIN_PERCENT` and `AI.MARGIN.PLAN_MAX_PERCENT`. Recommend the defaults.
   13. **Caps:** `CREDITS.CAPS.ENABLED=true` lets each owner cap the company, a role or one person, on their screen.
   14. **Sources by plan:** the limits `rag.documents` and `rag.storage_mb` (skill `tenshi-billing-setup`).
   15. **Privacy:** everything in the server (local model, local embeddings) or the texts may go to the providers.
3. **Show the proposal as a table** (question, answer, keys and values) and ask for a clear yes.
4. **Write it** with `--dry-run` first, then without it:
   `npm run tenshi config set -- AI.FEATURES.AGENTS=true AI.PLAN_FEATURES=["agents","complete","share"] --dry-run`.
   Then `npm run tenshi config check`: no warning about the AI may stay.
5. **Finish** with the skill `tenshi-verify`. The switches apply without a restart. Say what is left:
   - the plans with `ai_advanced` and `ai_<piece>`, their credits and the packs: skill `tenshi-billing-setup`;
   - the keys of the paid providers in `.env`, written by the user;
   - the screens read `GET /ai/features` and hide what is off: the skills of the web project.
