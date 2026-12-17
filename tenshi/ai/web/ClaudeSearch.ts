import type { AIConfig } from "tenshi/config/ConfigManager";
import { AIError } from "tenshi/ai/AIErrors";
import { getAIClient } from "tenshi/ai/AI";
import { searchProfileOf } from "tenshi/ai/AIConfig";
import { IWebSearchProvider, WebResult, WebSearchError, WebSearchOptions, cleanQuery, cleanResults } from "tenshi/ai/web/WebSearchTools";

/*
    3.1.26, AI.WEB.PROVIDER "claude": the search of the web of Claude itself (the server tool web_search of the Messages API), for
    the chat of ANY model: Claude only searches and brings the pages with the facts that answer the question; the model of the
    chat reads them as numbered sources, the same as with the other providers.

    It needs a profile of the provider "anthropic" (AI.WEB.PROFILE, or the first one there is), better with a cheap model. A
    search costs the platform AI.WEB.USD_PER_SEARCH and the tokens of the pages it read: one row of ai_usage ("chat:web") has both.
    The person pays the credit action ai.web_search and nothing else, so its price has to cover it (MarginService.ts: with a price
    under the minimum margin the web is off until the platform raises it).
*/

export class ClaudeSearch implements IWebSearchProvider {
    readonly name = "claude";

    constructor(private readonly ai: AIConfig) {}

    async search(query: string, k: number, options: WebSearchOptions = {}): Promise<WebResult[]> {
        const profile = searchProfileOf(this.ai);
        if (profile === null) throw new WebSearchError("The search of the web has no profile of the provider \"anthropic\" (AI.WEB.PROFILE)");
        try {
            const answer = await getAIClient(profile).searchWeb(cleanQuery(query, this.ai.WEB), k, this.ai.WEB.USD_PER_SEARCH,
                { purpose: "chat:web", userId: options.userId ?? null, free: true });
            return cleanResults(answer.results, k, this.ai.WEB);
        } catch (error) {
            // Without credits, or with a model the plan does not have, the chat answers that; what failed is said without its details
            if (error instanceof AIError && !["insufficient_credits", "model_blocked", "model_not_in_plan"].includes(error.code)) {
                throw new WebSearchError(`The search of the web did not answer (${error.code})`);
            }
            throw error;
        }
    }
}
