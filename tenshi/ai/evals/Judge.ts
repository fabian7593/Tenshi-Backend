import { AIClient, AICallContext } from "tenshi/ai/AIClient";
import { addUsage, AIMessage, AIUsage, emptyUsage } from "tenshi/ai/AITypes";
import { prompts } from "tenshi/ai/prompts/PromptRegistry";
import { escapeUntrusted, PromptError } from "tenshi/ai/prompts/PromptTemplate";

/*
    The LLM judge of the evals: a model scores an answer with a rubric (the prompt
    "evals.judge" of the registry) and must copy, as its evidence, quotes of the answer. The code then
    VERIFIES them: every quote must be in the answer. A verdict whose evidence is not in the answer is
    sent back once with the quotes that were not found; if it still invents them, the verdict does not
    count (score 0, verified false). So a judge cannot pass an answer by describing what it does not say
    (OWASP LLM09, misinformation of the judge itself). An empty answer scores 0 without asking a model.
*/

/** The prompt of the judge in the registry. */
export const JUDGE_PROMPT = "evals.judge";

export interface JudgeOptions {
    rubric: string;
    /** What the judged assistant received */
    task?: string | null;
    /** What a good answer contains */
    expected?: unknown;
    client: AIClient;
    context: AICallContext;
    /** Times the judge is asked (default 2: once more when its evidence was not in the answer) */
    attempts?: number;
}

export interface JudgeVerdict {
    /** 0..1 (the score of the judge / 10); 0 when the verdict could not be verified */
    score: number;
    passed: boolean;
    /** true when every quote of its evidence is in the answer */
    verified: boolean;
    evidence: string[];
    reasoning: string;
    /** The quotes that were not in the answer, or why there was no verdict */
    problems: string[];
    attempts: number;
    usage: AIUsage;
    /** The version of the prompt of the judge */
    prompt: { key: string; version: number } | null;
}

/** A text for the comparison of a quote: lower case, one space, no quotes around it. */
function normalized(text: string): string {
    return String(text ?? "").toLowerCase().replace(/[“”"‘’'`]/g, "").replace(/\s+/g, " ").trim();
}

/** The quotes of [evidence] that are not in [answer] (also searched in its escaped form: the judge read it escaped). */
export function missingQuotes(evidence: string[], answer: string): string[] {
    const plain = normalized(answer);
    const escaped = normalized(escapeUntrusted(answer));
    return evidence.filter(quote => {
        const wanted = normalized(quote);
        return wanted === "" || (!plain.includes(wanted) && !escaped.includes(wanted));
    });
}

interface RawVerdict {
    score: number;
    verdict: "pass" | "fail";
    evidence: string[];
    reasoning: string;
}

/** The verdict of the judge on [answer] (see the top of the file). */
export async function judgeAnswer(answer: string, options: JudgeOptions): Promise<JudgeVerdict> {
    const unverified = (problems: string[], attempts: number, usage: AIUsage, prompt: JudgeVerdict["prompt"], evidence: string[] = [], reasoning = ""): JudgeVerdict =>
        ({ score: 0, passed: false, verified: false, evidence, reasoning, problems, attempts, usage, prompt });
    if (String(answer ?? "").trim() === "") {
        return { ...unverified(["the answer is empty"], 0, emptyUsage(), null), verified: true };
    }

    const rendered = await prompts.get(JUDGE_PROMPT).render({
        rubric: options.rubric, task: options.task ?? "", answer,
        expected: options.expected === null || options.expected === undefined ? "" : options.expected,
    }, { userId: options.context.userId ?? null });
    if (rendered.outputSchema === null) {
        throw new PromptError("invalid", `The prompt ${JUDGE_PROMPT} v${rendered.version} has no output_schema`);
    }
    const prompt = { key: rendered.key, version: rendered.version };
    const maxAttempts = Math.max(1, options.attempts ?? 2);
    let messages: AIMessage[] = [{ role: "user", content: rendered.text }];
    let usage = emptyUsage();
    let last: RawVerdict | null = null;
    let missing: string[] = [];

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const structured = await options.client.structured<RawVerdict>(
            { messages, temperature: rendered.temperature ?? 0 }, rendered.outputSchema, rendered.context(options.context), { schemaName: "verdict" });
        usage = addUsage(usage, structured.usage);
        last = structured.value;
        // A verdict needs at least one quote (a version of the prompt without minItems cannot skip it)
        missing = last.evidence.length === 0 ? ["(no quote)"] : missingQuotes(last.evidence, answer);
        if (missing.length === 0) {
            return {
                score: Math.min(10, Math.max(0, last.score)) / 10, passed: last.verdict === "pass", verified: true,
                evidence: last.evidence, reasoning: last.reasoning, problems: [], attempts: attempt, usage, prompt,
            };
        }
        messages = [...messages, { role: "assistant", content: structured.result.text }, {
            role: "user",
            content: `These quotes of your evidence are not in the answer: ${missing.map(quote => JSON.stringify(quote)).join(", ")}. ` +
                     "Copy quotes exactly as they are written in the answer, or change your verdict.",
        }];
    }
    return unverified(missing.map(quote => `not in the answer: ${quote}`), maxAttempts, usage, prompt, last?.evidence ?? [], last?.reasoning ?? "");
}
