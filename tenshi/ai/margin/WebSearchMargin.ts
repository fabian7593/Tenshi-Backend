import type { AIConfig } from "tenshi/config/ConfigManager";
import { resolveAIProfile, searchProfileOf } from "tenshi/ai/AIConfig";

/*
    3.1.26: what a search of the web costs the platform and what it sells it for ("never at a loss", for the providers
    of AI.WEB.PROVIDER that charge: "claude" and "tavily").
    The provider charges each search (AI.WEB.USD_PER_SEARCH) and, with Claude, the tokens of the pages its model read; the person pays the credit
    action "ai.web_search". With a price that leaves less than AI.MARGIN.MIN_PERCENT the web is off, as a model is blocked.
*/

/** The tokens of one search: the pages it reads (measured with five to ten results) and the few lines it writes. */
const PAGES_TOKENS = 12_000;
const ANSWER_TOKENS = 800;

export type WebSearchBlock = "no_price" | "no_credit_value" | "below_margin";

export interface WebSearchMargin {
    provider: string;
    model: string;
    /** One search with its tokens, in US dollars (null: AI.PRICES does not have the model) */
    usd: number | null;
    /** What the person pays (the price of the platform for ai.web_search; 0 when it is free or inactive) */
    credits: number;
    /** The smallest price that keeps the minimum margin (null when it cannot be known) */
    minCredits: number | null;
    blocked: boolean;
    reason: WebSearchBlock | null;
}

/** Whether the provider of the search charges the platform for each one: its price has to cover it. */
export function chargesPerSearch(ai: AIConfig): boolean {
    return ai.WEB.PROVIDER === "claude" || (ai.WEB.PROVIDER === "tavily" && ai.WEB.USD_PER_SEARCH > 0);
}

/** What one search costs the platform (null: nothing, or the model has no price in AI.PRICES). */
export function webSearchUsd(ai: AIConfig): number | null {
    if (ai.WEB.PROVIDER === "tavily") return ai.WEB.USD_PER_SEARCH;
    const profile = ai.WEB.PROVIDER === "claude" ? searchProfileOf(ai) : null;
    const price = profile === null ? undefined : ai.PRICES?.[resolveAIProfile(ai, profile).model];
    if (price === undefined || price === null) return null;
    return ai.WEB.USD_PER_SEARCH + ((Number(price.INPUT_PER_MILLION) || 0) * PAGES_TOKENS + (Number(price.OUTPUT_PER_MILLION) || 0) * ANSWER_TOKENS) / 1_000_000;
}

/** The margin of the search of the web sold at [credits], with a credit worth [usdPerCredit]; null when its provider charges nothing. */
export function webSearchMargin(ai: AIConfig, credits: number, usdPerCredit: number | null): WebSearchMargin | null {
    const profile = ai.WEB.PROVIDER === "claude" ? searchProfileOf(ai) : null;
    if (profile === null && ai.WEB.PROVIDER !== "tavily") return null;
    const usd = webSearchUsd(ai);
    const minCredits = usd === 0 ? 0 : usd === null || usdPerCredit === null ? null : Math.ceil(usd / (usdPerCredit * (1 - ai.MARGIN.MIN_PERCENT / 100)) - 1e-9);
    const reason = usd === null ? "no_price" : minCredits === null ? "no_credit_value" : credits < minCredits ? "below_margin" : null;
    return { provider: ai.WEB.PROVIDER, model: profile === null ? "search" : resolveAIProfile(ai, profile).model, usd, credits, minCredits, blocked: reason !== null, reason };
}
