/*
    3.1.27: what a run of agents may look in, besides the app: the same kinds the person chooses in the chat.

        sources   the files of the company (and the ones its agency shares), with the tool SEARCH_FILES
        web       the web, with the tool SEARCH_WEB (each search is the credit action "ai.web_search")
        general   what the model knows: without it the agent answers only with what its tools give

    An agent says which of them it can use in its catalog (AgentCatalogEntry.knowledge); the person turns each one on or off
    when they start the run, within what the company allows (AIKnowledgeService), and the run keeps the choice (ai_runs.knowledge).
    Its orchestration reads it in orchestrator.knowledge and adds the tools (knowledgeFor, tenshi/builtin/ai/agents).
*/

export const RUN_KNOWLEDGE_KINDS = ["sources", "general", "web"] as const;
export type RunKnowledgeKind = typeof RUN_KNOWLEDGE_KINDS[number];
export type RunKnowledge = Record<RunKnowledgeKind, boolean>;

export const SEARCH_FILES = "search_company_files";
export const SEARCH_WEB = "search_web";

/** The kinds that are on, as ai_runs.knowledge keeps them ("sources,general"; "": none; null: the run has no choice). */
export function runKnowledgeText(knowledge: RunKnowledge | null): string | null {
    return knowledge === null ? null : RUN_KNOWLEDGE_KINDS.filter(kind => knowledge[kind]).join(",");
}

/** The kinds of ai_runs.knowledge, or null for a run without a choice. */
export function runKnowledgeOf(text: string | null | undefined): RunKnowledge | null {
    if (text === null || text === undefined) return null;
    const on = text.split(",");
    return { sources: on.includes("sources"), general: on.includes("general"), web: on.includes("web") };
}
