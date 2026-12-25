import { config } from "@TenshiJS/index";
import { JsonSchema } from "@TenshiJS/ai/json/JsonSchema";
import { AITool } from "@TenshiJS/ai/tools/ToolLoop";
import { Orchestrator } from "@TenshiJS/ai/agents/Orchestrator";
import { crossesRunCap, runBudgetOf } from "@TenshiJS/ai/agents/RunBudget";
import { SEARCH_FILES, SEARCH_WEB } from "@TenshiJS/ai/agents/RunKnowledge";
import { webSearchProvider } from "@TenshiJS/ai/web/WebSearch";
import { isCreditRefusal, spendCreditsFor } from "@TenshiJS/credits/SpendCredits";
import { priceOfAction } from "@TenshiJS/credits/CreditActions";
import { languageOfUser } from "@TenshiJS/i18n/PersonLanguage";
import { AI_WEB_SEARCH_ACTION, aiKnowledgeService } from "@TenshiJS/builtin/ai/services/AIKnowledgeService";
import { companyFileParts, searchFiles } from "@TenshiJS/builtin/ai/utils/CompanyFiles";

/*
    3.1.27: the two searches of an agent, for what the person let it look in (orchestrator.knowledge):

        const { tools, instructions } = await knowledgeFor(orchestrator);
        await orchestrator.runAgent({ name: "worker", prompt, instructions, tools: [...appTools, ...tools] }, task);

    The files are the ones of the company of the run and the ones its agency shares, never another one. The web is asked only when
    the agent needs it: each search is the credit action "ai.web_search", counts for the cap of the run, and one that fails or finds
    nothing is free. What the company turned off after the run was asked is off: it is read again each time the run works.
*/

/** The longest text of one result: the model reads several, and its window is also for the task. */
const MAX_RESULT_CHARS = 1200;

const queryArgument = (query: string): JsonSchema => ({
    type: "object", additionalProperties: false, required: ["query"],
    properties: { query: { type: "string", minLength: 2, maxLength: 300, description: query } },
});

const queryOf = (args: unknown): string => String((args as { query?: unknown } | null)?.query ?? "").trim();

/** The search in the files of the company (null: there is no file to read). */
async function filesTool(userId: string): Promise<AITool | null> {
    const parts = await companyFileParts(userId);
    if (parts.length === 0) return null;
    return {
        definition: {
            name: SEARCH_FILES,
            description: "Searches the files the company saved (policies, price lists, manuals, contracts) and answers the parts about the query, with the file of each one.",
            parameters: queryArgument("What to look for, in a few words"),
        },
        execute: async (args) => {
            const query = queryOf(args);
            if (query === "") return { ok: false, error: "query is required" };
            const hits = await searchFiles(parts, query, userId, "agent:sources");
            return hits.length === 0 ? { ok: true, results: [], note: "No file says anything about it." }
                : { ok: true, results: hits.map(hit => ({ file: hit.title ?? hit.source, text: hit.content.slice(0, MAX_RESULT_CHARS) })) };
        },
    };
}

/** The search of the web (null: the platform has none). */
function webTool(userId: string, runId: string): AITool | null {
    const provider = webSearchProvider();
    if (provider === null) return null;
    return {
        definition: {
            name: SEARCH_WEB,
            description: "Searches the web for something from outside the company (a fact, a rule, a price of a supplier) and answers a few pages, with the link of each one.",
            parameters: queryArgument("What to look for, as it would be typed in a search engine; never private data of a person or of the company"),
        },
        // Its answers are pages of anybody. It does not count as sending: a search engine reads the words, not who wrote a page
        outside: true,
        execute: async (args, context) => {
            const query = queryOf(args);
            if (query === "") return { ok: false, error: "query is required" };
            const price = await priceOfAction(AI_WEB_SEARCH_ACTION.code);
            if (price?.active && crossesRunCap(runBudgetOf(runId), price.credits)) {
                return { ok: false, error: "This run has no credits left for a search of the web: go on without it and say so." };
            }
            try {
                let charged = 0;
                const results = await spendCreditsFor(userId, AI_WEB_SEARCH_ACTION.code, async (credits) => {
                    charged = credits;
                    return provider.search(query, config.AI.WEB.RESULTS, { language: await languageOfUser(userId), userId });
                }, found => found.length > 0);
                if (results.length === 0) return { ok: true, results: [], note: "The web gave nothing about it." };
                context.onCredits?.(charged);
                return { ok: true, results: results.map(page => ({ title: page.title, link: page.url, text: page.snippet.slice(0, MAX_RESULT_CHARS) })) };
            } catch (error) {
                if (isCreditRefusal(error)) return { ok: false, error: "There are no credits left for a search of the web: go on without it and say so." };
                throw error;
            }
        },
    };
}

/** The tools and the lines for what the run of [orchestrator] may look in (none when its agent has no choice, or it has no person). */
export async function knowledgeFor(orchestrator: Orchestrator): Promise<{ tools: AITool[]; instructions: string }> {
    const { userId, knowledge } = orchestrator;
    if (userId === null || knowledge === null) return { tools: [], instructions: "" };
    const now = await aiKnowledgeService().stillAllowed(userId, knowledge);
    const files = now.sources ? await filesTool(userId) : null;
    const web = now.web ? webTool(userId, orchestrator.id) : null;
    const lines = [
        files === null ? null : `- ${SEARCH_FILES} reads the files of the company. Use it for its policies, prices, documents and anything the app does not have, and name the file each fact comes from.`,
        web === null ? null : `- ${SEARCH_WEB} searches the web and each search costs credits: use it only for something from outside the company, with good words the first time, and give the link of what you use.`,
        now.general ? "- For what the tools do not give you may use what you know, saying that it is general knowledge and not from the company."
            : "- Answer only with what the tools give you; for anything else, say that you do not have that information.",
    ];
    return { tools: [files, web].filter((tool): tool is AITool => tool !== null), instructions: lines.filter(line => line !== null).join("\n") };
}
