import { RagHit } from "tenshi/ai/rag/RagTypes";
import { fenceUntrusted } from "tenshi/ai/guardrails/UntrustedContent";
import { hostOf, WebResult } from "tenshi/ai/web/WebSearch";

/*
    The prompt of a grounded answer: the model answers only from numbered sources and cites them
    as [1], [2]. The citations are then checked by the code (extractCitations): an answer without a
    valid citation is not grounded, whatever the model says.

    The instructions are the prompt "rag.answer" of the registry (tenshi/ai/prompts/seeds); this
    file writes the user message. Every source goes fenced as data (<untrusted_data>, escaped): a
    document cannot close its fence nor pass for an instruction (OWASP LLM01 indirect and LLM09).
*/

/** The prompt of the registry with the instructions of a grounded answer. */
export const GROUNDED_ANSWER_PROMPT = "rag.answer";

/** Longest text of one source inside the prompt (the chunks are already short; this is a guard). */
const MAX_SOURCE_CHARS = 2000;

/**
 * The user message for [question] with [hits] as numbered sources, each one fenced as data. 3.1.19: the results of the
 * web [web] follow them, numbered after the files, each one with its title and its text inside the fence.
 */
export function groundedQuestion(question: string, hits: RagHit[], web: WebResult[] = []): string {
    const files = hits.map((hit, index) =>
        `[${index + 1}] ${fenceUntrusted(hit.content.slice(0, MAX_SOURCE_CHARS), `document:${hit.source}`)}`);
    const pages = web.map((result, index) =>
        `[${hits.length + index + 1}] ${fenceUntrusted(`${result.title}\n${result.snippet}`.slice(0, MAX_SOURCE_CHARS), `web:${hostOf(result.url)}`)}`);
    return `Sources:\n\n${[...files, ...pages].join("\n\n")}\n\nQuestion: ${question}`;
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

/** The words of [text] that can tell a source from another (4 letters or more, or a number), without accents nor case. */
function wordsOf(text: string): Set<string> {
    return new Set(text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().match(/\p{L}{4,}|\d{2,}/gu) ?? []);
}

/**
 * 3.1.23: [answer] without the citations of what the tools of the app said. With numbered sources and tools in the same
 * question, a model puts "[1]" after a fact it read in the app. A citation goes when no word before it is in the source it
 * cites ([sources], in the order of their numbers), when the tools answered more of them ([fromTools]), or when that source
 * does not exist.
 */
export function withoutMisplacedCitations(answer: string, sources: string[], fromTools: string[]): string {
    if (fromTools.length === 0 || sources.length === 0) return answer;
    const inTools = wordsOf(fromTools.join("\n"));
    const inSource = sources.map(wordsOf);
    let from = 0;
    return answer.replace(/[ \t]?\[(\d{1,3})\]/g, (marker, number: string, at: number) => {
        // The sentence the citation closes: from the last end of a sentence, or the last citation
        const before = answer.slice(from, at);
        const sentence = wordsOf(before.split(/(?<=[.!?。！？])\s+|\n/).filter(part => part.trim() !== "").pop() ?? "");
        from = at + marker.length;
        const source = inSource[Number(number) - 1];
        if (source === undefined) return "";
        const hits = (words: Set<string>) => [...sentence].filter(word => words.has(word)).length;
        return hits(source) === 0 || hits(inTools) > hits(source) ? "" : marker;
    });
}
