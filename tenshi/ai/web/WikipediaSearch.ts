import type { AIWebConfig } from "tenshi/config/ConfigManager";
import { IWebSearchProvider, WebResult, WebSearchError, WebSearchOptions, cleanQuery, cleanResults, readJson } from "tenshi/ai/web/WebSearchTools";

/*
    3.1.26, AI.WEB.PROVIDER "wikipedia": the Wikipedia of the language of the person, by its public API. Free, without a key and
    without anything to install: for a SaaS that starts, and for a demo. It is an encyclopedia: it knows what things are, not the
    news, the prices nor the opening hours ("claude" does that).

    One request brings the articles that fit best: their first lines (what the thing is) and the piece where the words of the
    question are (a date, a figure). Wikipedia looks for every word of the question, and a
    question has words no article has ("when", "please"): with nothing found, it asks again for any of them.
    Wikimedia asks who calls it: the User-Agent names Tenshi and AI.WEB.CONTACT (an address of the platform, never of the person).
*/

const EDITIONS: Record<string, string> = { en: "en", es: "es", "pt-BR": "pt", pt: "pt", ja: "ja", "zh-CN": "zh", zh: "zh" };
/** Only words go: its search reads the signs as orders ("insource:", "-word", quotes, wildcards). */
const SIGNS = /[^\p{L}\p{M}\p{N}\s'’.-]|(^|\s)[-.]+/gu;

/** The words that only ask, in the languages written without spaces: there they would be part of the word they touch. */
const ASKING = /什么是|是什么|什么|为什么|怎么|如何|多少|请问|[吗呢]|とは何ですか|とは|何ですか|ですか|について|教えてください|教えて/g;
/** The short text of an article: its first lines, and the piece that matched the question when it says something else. */
function textOf(extract: unknown, piece: unknown, max: number): string {
    const start = String(extract ?? "").replace(/\s+/g, " ").trim();
    // The piece comes as HTML, with the words that matched in a <span>
    const match = String(piece ?? "").replace(/<[^>]*>/g, "").replace(/&(quot|amp|lt|gt|#0?39|nbsp);/g, " ").replace(/\s+/g, " ").trim();
    if (match === "" || start.includes(match.slice(0, 60))) return start;
    const room = Math.max(0, max - match.length - 3);
    return `${start.length > room ? `${start.slice(0, room).trim()}…` : start} … ${match}`;
}

export class WikipediaSearch implements IWebSearchProvider {
    readonly name = "wikipedia";

    constructor(private readonly settings: AIWebConfig) {}

    async search(query: string, k: number, options: WebSearchOptions = {}): Promise<WebResult[]> {
        const words = cleanQuery(query, this.settings).replace(SIGNS, " ").replace(ASKING, " ").replace(/\s+/g, " ").trim();
        if (words === "") return [];
        const edition = EDITIONS[options.language ?? "en"] ?? "en";
        const found = await this.ask(edition, words, k, options);
        // A word of three letters or fewer says little ("the", "qué"); Chinese and Japanese are not written with spaces
        const main = words.split(" ").filter(word => word.length > 3);
        return found.length > 0 || main.length < 2 ? found : this.ask(edition, main.slice(0, 12).join(" OR "), k, options);
    }

    private async ask(edition: string, text: string, k: number, options: WebSearchOptions): Promise<WebResult[]> {
        const url = new URL(`https://${edition}.wikipedia.org/w/api.php`);
        const asked: Record<string, string> = {
            action: "query", format: "json", formatversion: "2", generator: "search", gsrsearch: text, gsrlimit: String(k), gsrnamespace: "0",
            list: "search", srsearch: text, srlimit: String(k), srnamespace: "0", srprop: "snippet",
            prop: "extracts|info", exintro: "1", explaintext: "1", exchars: String(Math.min(1200, this.settings.MAX_SNIPPET_CHARS)), exlimit: "max", inprop: "url",
        };
        for (const [name, value] of Object.entries(asked)) url.searchParams.set(name, value);
        const contact = this.settings.CONTACT === "" ? "" : ` (${this.settings.CONTACT})`;
        const body = await readJson(url, { headers: { Accept: "application/json", "User-Agent": `TenshiBot/2.1${contact}` } }, this.settings, options.signal);
        if (body?.error !== undefined) throw new WebSearchError(`The search of the web answered: ${String(body.error?.code ?? "error")}`);
        const pages: any[] = Array.isArray(body?.query?.pages) ? body.query.pages : [];
        const pieces = new Map<unknown, unknown>((Array.isArray(body?.query?.search) ? body.query.search : []).map((item: any) => [item?.pageid, item?.snippet]));
        return cleanResults([...pages].sort((a, b) => Number(a?.index ?? 0) - Number(b?.index ?? 0))
            .map(page => ({ title: page?.title, url: page?.fullurl, snippet: textOf(page?.extract, pieces.get(page?.pageid), this.settings.MAX_SNIPPET_CHARS) })), k, this.settings);
    }
}
