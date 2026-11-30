import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { AiPrompt } from "@TenshiJS/entity/AiPrompt";
import { AiPromptVersion } from "@TenshiJS/entity/AiPromptVersion";
import { defineCacheNamespace } from "@TenshiJS/cache/CacheFactory";
import { PROMPTS_CACHE_OPTIONS } from "@TenshiJS/ai/prompts/PromptSources";
import { seedPrompts } from "@TenshiJS/ai/prompts/PromptSeeder";
import PromptRoutes, { AI_PROMPT_MODULE, AI_PROMPT_PUBLISH_PERMISSION } from "@TenshiJS/builtin/prompts/routers/PromptRoutes";

/**
 * Module prompts (; made with npm run tenshi generate module AiPrompt, then adapted): the
 * registry of versioned prompts in the database. The code asks for a prompt by its key
 * (prompts.get("support.reply").render({...}), tenshi/ai/prompts); the admin creates versions, publishes
 * them (a published version never changes), runs A/B tests with feature flags and rolls back in one
 * step. The prompt files of the project (tenshi/ai/prompts/seeds and AI.PROMPTS.SEED_DIRS) are seeded at
 * every start without ever replacing a published version.
 *
 * Off: the code uses the prompt files directly (version 0); the tables and their versions stay.
 * The prompts are of the platform (not of one organization), like the plans and the credit rates.
 */
export const promptsModule = defineModule({
    name: "prompts",
    version: "2.0.0",
    description: "The registry of versioned prompts: versions, A/B tests with feature flags, rollback and seeds from files",
    routes: () => [new PromptRoutes()],
    disabledMessage: ConstMessagesJson.PROMPTS_DISABLED,
    entities: [AiPrompt, AiPromptVersion],
    migrations: [coreModuleMigrationsDir("prompts")],
    // Every process keeps the versions it read a few seconds; a change of the admin clears them all
    onLoad: () => defineCacheNamespace("prompts", PROMPTS_CACHE_OPTIONS),
    // The prompt files of the project: only what is missing is added
    seed: (dataSource) => seedPrompts(dataSource),
    permissions: [
        { module: AI_PROMPT_MODULE, actions: ["CREATE", "UPDATE", "GET_BY_ID", "GET_ALL"], description: "Manage the prompts of the registry and their drafts", scoped: false },
        { key: AI_PROMPT_PUBLISH_PERMISSION, description: "Change the version of a prompt the calls use: publish, activate, roll back and A/B tests" },
    ],
    auditedActions: [
        "ai_prompt.created", "ai_prompt.updated", "ai_prompt.activated", "ai_prompt.rolled_back",
        "ai_prompt.experiment_started", "ai_prompt.experiment_stopped", "ai_prompt.integrity_failed",
        "ai_prompt_version.created", "ai_prompt_version.updated", "ai_prompt_version.published", "ai_prompt_version.archived",
    ],
});
