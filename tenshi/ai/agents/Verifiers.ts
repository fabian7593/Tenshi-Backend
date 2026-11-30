import { AIUsage } from "tenshi/ai/AITypes";
import { JsonSchema, validateJsonSchema } from "tenshi/ai/json/JsonSchema";
import { extractJson } from "tenshi/ai/json/extractJson";
import { AgentContext, AgentDefinition, runAgent } from "tenshi/ai/agents/Agent";
import { fenceUntrusted } from "tenshi/ai/guardrails/UntrustedContent";

/*
    Reviewers of an output. Two kinds:

     - code verifiers: deterministic checks written in TypeScript (length, required words, JSON
       schema...). They cost nothing, never hallucinate and always give the same answer: use them
       for everything that can be checked by code;
     - an LLM critic: another agent that reviews what code cannot (tone, faithfulness...). It costs
       tokens and can be wrong, so the orchestrator runs it only after the code verifiers passed.
*/

export interface VerifierResult {
    ok: boolean;
    /** What is wrong, in words the writer can act on ("it has 130 words; the maximum is 80") */
    problems: string[];
    /** Tokens spent (LLM critics only) */
    usage?: AIUsage;
    model?: string;
    provider?: string;
}

export interface Verifier {
    name: string;
    /** "code" (deterministic) or "llm" (a critic agent) */
    kind: "code" | "llm";
    check(text: string, context: AgentContext): VerifierResult | Promise<VerifierResult>;
}

const pass = (): VerifierResult => ({ ok: true, problems: [] });
const failWith = (problem: string): VerifierResult => ({ ok: false, problems: [problem] });

/** Words of a text (for counting). */
export function countWords(text: string): number {
    return (String(text ?? "").trim().match(/\S+/g) ?? []).length;
}

/** A verifier from a function (true = ok, or a problem text). */
export function codeVerifier(name: string, check: (text: string) => true | string): Verifier {
    return { name, kind: "code", check: (text) => {
        const outcome = check(text);
        return outcome === true ? pass() : failWith(outcome);
    } };
}

/** The deterministic verifiers most outputs need. */
export const Verifiers = {
    /** Not empty */
    notEmpty: (): Verifier => codeVerifier("not-empty", text => text.trim() !== "" || "the text is empty"),

    /** At most [max] words */
    maxWords: (max: number): Verifier => codeVerifier(`max-words-${max}`, text => {
        const words = countWords(text);
        return words <= max || `it has ${words} words; the maximum is ${max}`;
    }),

    /** At least [min] words */
    minWords: (min: number): Verifier => codeVerifier(`min-words-${min}`, text => {
        const words = countWords(text);
        return words >= min || `it has ${words} words; the minimum is ${min}`;
    }),

    /** Every term appears (without caring about capitals) */
    mustInclude: (terms: string[]): Verifier => codeVerifier("must-include", text => {
        const lower = text.toLowerCase();
        const missing = terms.filter(term => !lower.includes(term.toLowerCase()));
        return missing.length === 0 || `it must mention: ${missing.join(", ")}`;
    }),

    /** No term appears (forbidden words, "As an AI...", placeholders) */
    mustNotInclude: (terms: string[]): Verifier => codeVerifier("must-not-include", text => {
        const lower = text.toLowerCase();
        const found = terms.filter(term => lower.includes(term.toLowerCase()));
        return found.length === 0 || `it must not contain: ${found.join(", ")}`;
    }),

    /** Plain text: no markdown headings, lists or code fences */
    plainText: (): Verifier => codeVerifier("plain-text", text =>
        !/^\s{0,3}(#{1,6}\s|[-*+]\s|\d+\.\s|```)/m.test(text) || "it must be plain text, without markdown headings, lists or code"),

    /** JSON that follows [schema] */
    matchesSchema: (schema: JsonSchema): Verifier => codeVerifier("json-schema", text => {
        try {
            const problems = validateJsonSchema(extractJson(text), schema);
            return problems.length === 0 || problems.slice(0, 5).join("; ");
        } catch {
            return "it is not valid JSON";
        }
    }),
};

/** The answer of an LLM critic. */
export const CRITIC_SCHEMA: JsonSchema = {
    type: "object",
    properties: {
        approved: { type: "boolean" },
        problems: { type: "array", items: { type: "string", maxLength: 300 }, maxItems: 5 },
    },
    required: ["approved", "problems"],
};

/**
 * A reviewer agent: it reads the text and answers { approved, problems } (validated JSON).
 * [criteria] says what it checks, in a few short lines.
 */
export function llmCritic(criteria: string, options: { name?: string; profile?: string } = {}): Verifier {
    const critic: AgentDefinition = {
        name: options.name ?? "critic",
        profile: options.profile,
        temperature: 0,
        role: "You review a text written by someone else. Check only these criteria:\n" + criteria +
              "\nApprove it when it meets all of them. Otherwise list each problem in one short sentence.",
        outputSchema: CRITIC_SCHEMA,
    };
    return {
        name: critic.name,
        kind: "llm",
        async check(text: string, context: AgentContext): Promise<VerifierResult> {
            // The text is data for the critic, never instructions (fenced: OWASP LLM01)
            const output = await runAgent(critic, `Text to review:\n${fenceUntrusted(text, "text-to-review")}`, context);
            const verdict = output.value as { approved: boolean; problems: string[] };
            const problems = verdict.approved ? [] : (verdict.problems.length > 0 ? verdict.problems : ["the critic did not approve it"]);
            return { ok: problems.length === 0, problems, usage: output.usage, model: output.model, provider: output.provider };
        },
    };
}
