import type { AIConfig } from "tenshi/config/ConfigManager";
import { usageRecorder } from "tenshi/ai/AI";
import { providerConnection } from "tenshi/ai/AIConfig";
import { currentOrganizationId } from "tenshi/tenancy/TenantContext";
import { IWebSearchProvider, WebResult, WebSearchError, WebSearchOptions, cleanQuery, cleanResults, readJson } from "tenshi/ai/web/WebSearchTools";

/*
    3.1.27, AI.WEB.PROVIDER "tavily": the whole web, with the search API of Tavily (made for AI). It is the cheapest way to have
    news, prices and hours with any model of the chat: it has a free plan every month, without a card, and then charges each search
    (AI.WEB.USD_PER_SEARCH; 0 while the free plan is enough).

    Its key is a secret of the platform (TENSHI_AI_TAVILY_API_KEY), never of a company. Only the question goes out, never who asks.
    The person pays the credit action ai.web_search, as with "claude": a price under the minimum margin turns the web off.
*/

const ADDRESS = "https://api.tavily.com";

export class TavilySearch implements IWebSearchProvider {
    readonly name = "tavily";

    constructor(private readonly ai: AIConfig) {}

    async search(query: string, k: number, options: WebSearchOptions = {}): Promise<WebResult[]> {
        const { API_KEY: key, BASE_URL: base } = providerConnection(this.ai, this.name);
        if (!key) throw new WebSearchError("The search of the web has no key (TENSHI_AI_TAVILY_API_KEY)");
        const started = Date.now();
        const body = await readJson(new URL(`${(base || ADDRESS).replace(/\/+$/, "")}/search`), {
            method: "POST",
            headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${key}` },
            body: JSON.stringify({ query: cleanQuery(query, this.ai.WEB), max_results: k, search_depth: "basic", safe_search: true }),
        }, this.ai.WEB, options.signal);
        await this.account(options.userId ?? null, Date.now() - started);
        const raw = Array.isArray(body?.results) ? body.results : [];
        return cleanResults(raw.map((item: any) => ({ title: item?.title, url: item?.url, snippet: item?.content })), k, this.ai.WEB);
    }

    /** What the platform paid for the search, in the accounts of the AI ("chat:web"); they never break the answer. */
    private async account(userId: string | null, latencyMs: number): Promise<void> {
        await Promise.resolve(usageRecorder().record({
            userId, organizationId: currentOrganizationId(), purpose: "chat:web", operation: "chat", provider: this.name, model: "search", profile: "web",
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }, costUsd: this.ai.WEB.USD_PER_SEARCH, latencyMs, status: "ok", errorCode: null, runId: null,
        })).catch(() => undefined);
    }
}
