import ConfigManager, { AIWebConfig } from "tenshi/config/ConfigManager";

/*
    3.1.19, the search of the web for the chat (d25). The question goes to a search provider of the platform and its
    best results go to the model as numbered sources, fenced as data (OWASP LLM01 indirect): the model cites them and the
    answer links to them. Only the title, the address and the short text the search gives are used: no page is opened.

        AI.WEB.PROVIDER  "none"     no search: the piece "web" is off (the default)
                         "searxng"  SearXNG, open source, run by the platform (AI.WEB.BASE_URL, with its JSON format on):
                                    free, and the question goes only to the engines it is set to ask
                         "fake"     fixed results, for the tests

    Another provider (a paid search API, the native search of a model provider) is one more class with the same
    interface. The question leaves the server: the docs say so to the company that turns the web on.
*/

/** One result of a search: what the model reads and what the citation links to. */
export interface WebResult {
    title: string;
    /** Always http or https */
    url: string;
    snippet: string;
}

export interface WebSearchOptions {
    /** The language of the person ("es"), for the search engines that use it */
    language?: string;
    signal?: AbortSignal;
}

export interface IWebSearchProvider {
    readonly name: string;
    search(query: string, k: number, options?: WebSearchOptions): Promise<WebResult[]>;
}

/** A search that failed (the provider did not answer, or answered something else): the chat answers 502. */
export class WebSearchError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "WebSearchError";
    }
}

/** Control characters and the spaces in a row become one space; the text is cut at [max]. */
function cleanText(value: unknown, max: number): string {
    // eslint-disable-next-line no-control-regex
    return String(value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();
}

/** [value] as an http(s) address, or null (a javascript:, data: or broken address is never linked). */
export function safeWebUrl(value: unknown): string | null {
    try {
        const url = new URL(String(value ?? ""));
        return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
    } catch {
        return null;
    }
}

/** The host of [url] without "www." ("example.com"), what a citation of the web names. */
export function hostOf(url: string): string {
    try {
        return new URL(url).hostname.replace(/^www\./, "");
    } catch {
        return url;
    }
}

/** The results of [raw] that have an http(s) address, cleaned and cut, at most [k], without repeated addresses. */
export function cleanResults(raw: Array<{ title?: unknown; url?: unknown; snippet?: unknown }>, k: number, settings: AIWebConfig): WebResult[] {
    const seen = new Set<string>();
    const results: WebResult[] = [];
    for (const item of raw) {
        const url = safeWebUrl(item.url);
        if (url === null || seen.has(url)) continue;
        seen.add(url);
        results.push({ title: cleanText(item.title, 200) || hostOf(url), url, snippet: cleanText(item.snippet, settings.MAX_SNIPPET_CHARS) });
        if (results.length >= k) break;
    }
    return results;
}

/** SearXNG of the platform: GET <BASE_URL>/search?q=&format=json. */
export class SearxngWebSearch implements IWebSearchProvider {
    readonly name = "searxng";

    constructor(private readonly settings: AIWebConfig) {}

    async search(query: string, k: number, options: WebSearchOptions = {}): Promise<WebResult[]> {
        const url = new URL(`${this.settings.BASE_URL}/search`);
        url.searchParams.set("q", cleanText(query, this.settings.MAX_QUERY_CHARS));
        url.searchParams.set("format", "json");
        url.searchParams.set("safesearch", "1");
        if (options.language) url.searchParams.set("language", options.language);
        const signals = [AbortSignal.timeout(this.settings.TIMEOUT_MS), ...(options.signal ? [options.signal] : [])];
        let body: any;
        try {
            const response = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.any(signals) });
            if (!response.ok) throw new WebSearchError(`The search of the web answered ${response.status}`);
            body = await response.json();
        } catch (error) {
            if (error instanceof WebSearchError) throw error;
            if (options.signal?.aborted) throw error;
            throw new WebSearchError(`The search of the web did not answer: ${error instanceof Error ? error.message : String(error)}`);
        }
        const raw = Array.isArray(body?.results) ? body.results : [];
        return cleanResults(raw.map((item: any) => ({ title: item?.title, url: item?.url, snippet: item?.content })), k, this.settings);
    }
}

/** Fixed results that name the question, for the tests (AI.WEB.PROVIDER "fake"). */
export class FakeWebSearch implements IWebSearchProvider {
    readonly name = "fake";

    constructor(private readonly settings: AIWebConfig) {}

    async search(query: string, k: number): Promise<WebResult[]> {
        const words = cleanText(query, this.settings.MAX_QUERY_CHARS);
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
    const settings = ConfigManager.getInstance().getConfig().AI.WEB;
    if (settings.PROVIDER === "searxng") return new SearxngWebSearch(settings);
    if (settings.PROVIDER === "fake") return new FakeWebSearch(settings);
    return null;
}
