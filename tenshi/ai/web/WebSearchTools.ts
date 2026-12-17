import type { AIWebConfig } from "tenshi/config/ConfigManager";
import { assertNotProbing } from "tenshi/openapi/RouteProbe";

/*
    The search of the web (WebSearch.ts): what its providers share. A result is a title, an http(s) address and a short text,
    always cleaned and cut: what a page says is data of somebody else.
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
    /** 3.1.26: who asks, for the accounts of a search that is paid (never sent to the search) */
    userId?: string | null;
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
export function cleanText(value: unknown, max: number): string {
    // eslint-disable-next-line no-control-regex
    return String(value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();
}

/** The question as it is sent: one line, at most AI.WEB.MAX_QUERY_CHARS. */
export function cleanQuery(query: string, settings: AIWebConfig): string {
    return cleanText(query, settings.MAX_QUERY_CHARS);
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

/** The JSON of [url], within AI.WEB.TIMEOUT_MS and while [stop] does not fire; anything else is a WebSearchError. */
export async function readJson(url: URL, init: { headers: Record<string, string>; method?: "GET" | "POST"; body?: string }, settings: AIWebConfig, stop?: AbortSignal): Promise<any> {
    assertNotProbing("The search of the web");
    const signals = [AbortSignal.timeout(settings.TIMEOUT_MS), ...(stop ? [stop] : [])];
    try {
        const response = await fetch(url, { ...init, signal: AbortSignal.any(signals) });
        if (!response.ok) throw new WebSearchError(`The search of the web answered ${response.status}`);
        return await response.json();
    } catch (error) {
        if (error instanceof WebSearchError) throw error;
        if (stop?.aborted) throw error;
        throw new WebSearchError(`The search of the web did not answer: ${error instanceof Error ? error.message : String(error)}`);
    }
}
