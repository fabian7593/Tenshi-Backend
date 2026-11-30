import { RagHit } from "tenshi/ai/rag/RagTypes";
import { fenceUntrusted } from "tenshi/ai/guardrails/UntrustedContent";

/*
    The prompt of a grounded answer: the model answers only from numbered sources and cites them
    as [1], [2]. The citations are then checked by the code (extractCitations): an answer without a
    valid citation is not grounded, whatever the model says.

    The instructions are the prompt "rag.answer" of the registry (tenshi/ai/prompts/seeds); this
    file writes the user message. Every source goes fenced as data (<untrusted_data>, escaped): a
    document cannot close its fence nor pass for an instruction (OWASP LLM01 indirect and LLM08).
*/

/** The prompt of the registry with the instructions of a grounded answer. */
export const GROUNDED_ANSWER_PROMPT = "rag.answer";

/** Longest text of one source inside the prompt (the chunks are already short; this is a guard). */
const MAX_SOURCE_CHARS = 2000;

/** The user message for [question] with [hits] as numbered sources, each one fenced as data. */
export function groundedQuestion(question: string, hits: RagHit[]): string {
    const sources = hits.map((hit, index) =>
        `[${index + 1}] ${fenceUntrusted(hit.content.slice(0, MAX_SOURCE_CHARS), `document:${hit.source}`)}`).join("\n\n");
    return `Sources:\n\n${sources}\n\nQuestion: ${question}`;
}

/** The source numbers cited in [answer] that exist (1..sourceCount), in order of first use, without repeats. */
export function extractCitations(answer: string, sourceCount: number): number[] {
    const cited: number[] = [];
    for (const match of String(answer ?? "").matchAll(/\[(\d{1,3})\]/g)) {
        const number = Number(match[1]);
        if (number >= 1 && number <= sourceCount && !cited.includes(number)) {
            cited.push(number);
        }
    }
    return cited;
}
