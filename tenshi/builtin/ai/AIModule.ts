import ConfigManager from "@TenshiJS/config/ConfigManager";
import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { AI_ENTITIES } from "@TenshiJS/ai/entities";
import { AiConversation } from "@TenshiJS/ai/entities/AiConversation";
import { AiRun } from "@TenshiJS/ai/entities/AiRun";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { AI_CACHE_OPTIONS } from "@TenshiJS/ai/AICache";
import { defineCacheNamespace } from "@TenshiJS/cache/CacheFactory";
import { ADVANCED_FEATURE } from "@TenshiJS/ai/AITiers";
import { AI_PLAN_PIECES, isAIPieceByPlan, isAIPieceOn, planFeatureOf } from "@TenshiJS/ai/AIFeatures";
import { registerAgentRun } from "@TenshiJS/ai/agents/AgentRuns";
import { AGENT_RUN_JOB, handleAgentRunJob } from "@TenshiJS/ai/agents/AgentRunExecutor";
import { superviseAgentRuns } from "@TenshiJS/ai/agents/RunWatchdog";
import AIRoutes from "@TenshiJS/builtin/ai/routers/AIRoutes";
import { AI_INSTRUCTIONS_PERMISSION, AI_KNOWLEDGE_PERMISSION, AI_RULES_PERMISSION, AI_TASKS_PERMISSION, AI_USAGE_ORGANIZATION_PERMISSION } from "@TenshiJS/builtin/ai/utils/AIPermissions";
import { aiPrivacyHandler } from "@TenshiJS/builtin/ai/privacy/AIPrivacy";
import { draftVerifyRefineRun } from "@TenshiJS/builtin/ai/agents/DraftVerifyRefine";
import { chatRun } from "@TenshiJS/builtin/ai/agents/ChatRun";
import { examineNewModels, handleModelExamJob, MODEL_EXAM_JOB } from "@TenshiJS/ai/agents/exam/AgentModels";
import { SAMPLE_AGENTS } from "@TenshiJS/builtin/ai/agents/SampleAgents";
import { registerRunRules } from "@TenshiJS/builtin/ai/services/RunRulesHooks";
import { registerAITask } from "@TenshiJS/ai/tasks/AITasks";
import { SAMPLE_TASKS } from "@TenshiJS/builtin/ai/tasks/SampleTasks";
import { registerConversationEmbeddingSource, registerConversationIndex } from "@TenshiJS/ai/search/ConversationIndex";
import { registerScheduleKind } from "@TenshiJS/schedules/ScheduleKinds";
import { taskSchedule } from "@TenshiJS/builtin/ai/schedules/TaskSchedule";
import { AI_DATASETS } from "@TenshiJS/builtin/ai/reports/AIDatasets";
import { AiMemory } from "@TenshiJS/ai/entities/AiMemory";
import AIMemoryRoutes from "@TenshiJS/builtin/ai/routers/AIMemoryRoutes";
import { registerMemoryExtraction } from "@TenshiJS/builtin/ai/services/AIMemoryService";
import { AI_MEMORY_PERMISSION } from "@TenshiJS/builtin/ai/utils/AIMemoryText";
import { aiMemoryPrivacyHandler } from "@TenshiJS/builtin/ai/privacy/AIMemoryPrivacy";

/**
 * Module ai: chat, structured output, embeddings, agents and RAG over several providers
 * (tenshi/ai), with the conversations, runs and usage in the database.
 *
 * Every run of agents is a job of the durable queue ("ai.run", module queue) with a checkpoint
 * per step; the job tenshi:ai-runs pauses or fails the runs nobody works on. Multi-tenant: the runs
 * and the conversations belong to the organization they were started in.
 */
export const aiModule = defineModule({
    name: "ai",
    version: "2.0.0",
    description: "Chat, structured output, embeddings, agents and RAG",
    routes: () => [new AIRoutes(), new AIMemoryRoutes()],
    disabledMessage: ConstMessagesJson.AI_DISABLED,
    entities: [...AI_ENTITIES],
    // Whose a row is: the account that made the run or opened the conversation (tenancy:to-multi --strategy=per-user)
    tenantEntities: [
        { entity: AiRun, ownedBy: { userColumn: "user_id" } },
        { entity: AiConversation, ownedBy: { userColumn: "user_id" } },
        // Phase 4: what the AI remembers about a person, in each company
        { entity: AiMemory, ownedBy: { userColumn: "user_id" } },
    ],
    migrations: [coreModuleMigrationsDir("ai")],
    // The answers of the calls that ask for it (AICacheOptions) are cached: the admin of the cache knows the namespace.
    // The sample agent run of POST /ai/runs (an application registers its own in its modules)
    onLoad: () => {
        defineCacheNamespace("ai", AI_CACHE_OPTIONS);
        registerAgentRun(draftVerifyRefineRun);
        // 3.1.23: a change the chat wants to make in the app waits for its approval in this run
        registerAgentRun(chatRun);
        // 3.1.22: the sample agents of the catalog (AI.AGENTS.SAMPLES) and the rules of the company in every run
        for (const name of ConfigManager.getInstance().getConfig().AI.AGENTS.SAMPLES) {
            if (SAMPLE_AGENTS[name]) registerAgentRun(SAMPLE_AGENTS[name]);
        }
        registerRunRules();
        // 3.1.24: the tasks in cards that Tenshi brings (AI.TASKS.SAMPLES says which are on)
        for (const task of SAMPLE_TASKS) registerAITask(task);
        // 3.1.26: a task may run by itself (module schedules)
        registerScheduleKind(taskSchedule);
        // 3.1.13: the messages of the chat are a source of the module embeddings (a new model embeds them again)
        registerConversationEmbeddingSource();
    },
    // The worker of the runs of agents (every process of a cluster takes them)
    queueHandlers: (queue) => {
        queue.register(AGENT_RUN_JOB, handleAgentRunJob, { queue: "ai" });
        // 3.1.23: the exam of a model of the agents
        queue.register(MODEL_EXAM_JOB, handleModelExamJob, { queue: "ai" });
        // 3.1.13: the vectors of the new messages, for the search by meaning
        registerConversationIndex(queue);
        // Phase 4: the automatic mode of the memory across conversations
        registerMemoryExtraction(queue);
    },
    jobs: [
        // No run stays open for ever: the ones nobody works on are paused ("stalled") or failed
        { name: "tenshi:ai-runs", cron: "* * * * *", handler: () => superviseAgentRuns() },
        // 3.1.23: the models of the agents nobody examined yet (AI.AGENTS.EXAM.AUTO)
        { name: "tenshi:ai-exams", cron: "* * * * *", handler: async () => { await examineNewModels(); } },
    ],
    privacy: [aiPrivacyHandler, aiMemoryPrivacyHandler],
    // The advanced level, and each piece the configuration sells by plan (AI.PLAN_FEATURES)
    planFeatures: [
        { code: ADVANCED_FEATURE, group: "ai" },
        ...AI_PLAN_PIECES.map(piece => ({ code: planFeatureOf(piece), group: "ai", available: () => isAIPieceOn(piece) && isAIPieceByPlan(piece) })),
    ],
    // 3.1.25: what it opens to the reports (module reports)
    datasets: AI_DATASETS,
    permissions: [
        { module: "AI", actions: ["CREATE", "UPDATE", "DELETE", "GET_BY_ID", "GET_ALL"], description: "Use the AI routes (UPDATE: continue, close or cancel a run, rename a conversation; DELETE: delete a conversation)", grantTo: ["admin", "client"] },
        { key: AI_USAGE_ORGANIZATION_PERMISSION, description: "See the AI usage of every person of the active organization (GET /ai/usage/summary?scope=organization)", grantTo: ["admin", "owner"] },
        {
            key: AI_INSTRUCTIONS_PERMISSION, scope: "organization", grantTo: ["admin", "owner"],
            description: "Write the instructions the AI follows in the company, the agency or the client workspace (multi-tenant; PUT /ai/instructions)",
        },
        {
            key: AI_KNOWLEDGE_PERMISSION, scope: "organization", grantTo: ["admin", "owner"],
            description: "Decide what the AI may use in the company: its sources, the general knowledge of the model, the web and the app (multi-tenant; PUT /ai/knowledge)",
        },
        {
            key: AI_RULES_PERMISSION, scope: "organization", grantTo: ["admin", "owner"],
            description: "Set the rules of the AI of the company (topics, competitors, words, promises; PUT /ai/rules) and see the questions they stopped (GET /ai/rules/stopped)",
        },
        {
            key: AI_TASKS_PERMISSION, scope: "organization", grantTo: ["admin", "owner"],
            description: "Write the tasks of the company, the ones its people use with one click in the chat (POST, PUT and DELETE /ai/tasks)",
        },
        {
            key: AI_MEMORY_PERMISSION, scope: "organization", grantTo: ["admin", "client"],
            description: "See, add, change and delete what the AI remembers about me from one conversation to the next (phase 4; /ai/memory)",
        },
    ],
    // A call refused by a guardrail (a prompt injection...) is a security event
    auditedActions: ["ai_run.started", "ai_run.continued", "ai_run.closed", "ai_run.canceled", "ai.guardrail_blocked", "ai_conversation.shared", "ai_instructions.updated", "ai_knowledge.updated", "ai_rules.updated", "ai_task.created", "ai_task.updated", "ai_task.deleted", "ai_model.exam_started", "ai_memory.company_updated"],
    // What the MCP server of Tenshi offers of this module (module mcp): its routes, with their permission and credits
    mcpTools: [
        {
            name: "ai_chat", operation: "POST /ai/chat", permission: "ai.create", fixed: { stream: false },
            description: "Chat with the assistant of the application. Send conversation_id to go on with an earlier conversation; the answer has it.",
        },
        {
            name: "ai_get_conversation", operation: "GET /ai/conversations/:id", permission: "ai.get_by_id", readOnly: true,
            description: "Read one of my conversations with the assistant and its messages.",
        },
    ],
    mcpPrompts: [
        { key: "ai.task_extractor", permission: "ai.create", description: "Instructions to extract ONE task (title, priority, due date, tags) from a text." },
    ],
});
