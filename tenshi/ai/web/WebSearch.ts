import ConfigManager, { AIWebConfig } from "tenshi/config/ConfigManager";
import { ClaudeSearch } from "tenshi/ai/web/ClaudeSearch";
import { TavilySearch } from "tenshi/ai/web/TavilySearch";
import { WikipediaSearch } from "tenshi/ai/web/WikipediaSearch";
import { IWebSearchProvider, WebResult, WebSearchOptions, cleanQuery, cleanResults, readJson } from "tenshi/ai/web/WebSearchTools";

/*
    3.1.19, the search of the web for the chat (d25). The question goes to a search provider of the platform and its
    best results go to the model as numbered sources, fenced as data (OWASP LLM01 indirect): the model cites them and the
    answer links to them. Only the title, the address and the short text the search gives are used: no page is opened. So it
    works with any model, also a local one that knows nothing of the web.

        AI.WEB.PROVIDER  "none"       no search: the piece "web" is off (the default)
                         "claude"     the search of Claude itself (ClaudeSearch.ts): the whole web, paid by search; the model of
                                      the chat may be any other
                         "tavily"     the whole web, by the search API of Tavily (TavilySearch.ts, 3.1.27): a free plan every month and then
                                      paid by search, with any model of the chat
                         "wikipedia"  the Wikipedia of the language of the person (WikipediaSearch.ts): free and without a key,
                                      for what an encyclopedia knows
                         "searxng"    SearXNG, open source, run by the platform (AI.WEB.BASE_URL, with its JSON format on):
                                      free, and the question goes only to the engines it is set to ask
                         "fake"       fixed results, for the tests

    Another provider (a paid search API) is one more class with the same interface. The question leaves the server: the docs say
    so to the company that turns the web on.
*/

export { WebSearchError, cleanResults, hostOf, safeWebUrl } from "tenshi/ai/web/WebSearchTools";
export type { IWebSearchProvider, WebResult, WebSearchOptions } from "tenshi/ai/web/WebSearchTools";

/** SearXNG of the platform: GET <BASE_URL>/search?q=&format=json. */
export class SearxngWebSearch implements IWebSearchProvider {
    readonly name = "searxng";

    constructor(private readonly settings: AIWebConfig) {}

    async search(query: string, k: number, options: WebSearchOptions = {}): Promise<WebResult[]> {
        const url = new URL(`${this.settings.BASE_URL}/search`);
        url.searchParams.set("q", cleanQuery(query, this.settings));
        url.searchParams.set("format", "json");
        url.searchParams.set("safesearch", "1");
        if (options.language) url.searchParams.set("language", options.language);
        const body = await readJson(url, { headers: { Accept: "application/json" } }, this.settings, options.signal);
        const raw = Array.isArray(body?.results) ? body.results : [];
        return cleanResults(raw.map((item: any) => ({ title: item?.title, url: item?.url, snippet: item?.content })), k, this.settings);
    }
}

/** Fixed results that name the question, for the tests (AI.WEB.PROVIDER "fake"). */
export class FakeWebSearch implements IWebSearchProvider {
    readonly name = "fake";

    constructor(private readonly settings: AIWebConfig) {}

    async search(query: string, k: number): Promise<WebResult[]> {
        const words = cleanQuery(query, this.settings);
        return cleanResults([
            { title: `About ${words}`, url: "https://example.com/about", snippet: `What the web says about ${words}.` },
            { title: "A second page", url: "https://example.org/second", snippet: `More about ${words}.` },
            { title: "Not linked", url: "javascript:alert(1)", snippet: "An address that is never linked." },
        ], k, this.settings);
    }
}

let custom: IWebSearchProvider | null = null;

/** Tests: a provider of their own (null goes back to the configuration). */
export function useWebSearchProvider(provider: IWebSearchProvider | null): void {
    custom = provider;
}

/** The search provider of the configuration, or null when the platform has none (AI.WEB.PROVIDER "none"). */
export function webSearchProvider(): IWebSearchProvider | null {
    if (custom !== null) return custom;
    const { AI } = ConfigManager.getInstance().getConfig();
    const settings = AI.WEB;
    if (settings.PROVIDER === "wikipedia") return new WikipediaSearch(settings);
    if (settings.PROVIDER === "claude") return new ClaudeSearch(AI);
    if (settings.PROVIDER === "tavily") return new TavilySearch(AI);
    if (settings.PROVIDER === "searxng") return new SearxngWebSearch(settings);
    if (settings.PROVIDER === "fake") return new FakeWebSearch(settings);
    return null;
}
