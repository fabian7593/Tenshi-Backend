import { config } from "@TenshiJS/index";
import { AgentDefinition } from "@TenshiJS/ai/agents/Agent";
import { AgentRunDefinition } from "@TenshiJS/ai/agents/AgentRuns";
import { Verifier, Verifiers, llmCritic } from "@TenshiJS/ai/agents/Verifiers";
import { AgentRunInput, readAgentRunInput } from "@TenshiJS/builtin/ai/dtos/AIRequestDTO";

/*
    The sample agent run of POST /ai/runs { agent: "draft-verify-refine", input: {...} }:

      1. drafter  (one task: summarize the text)
      2. verifiers (code: not empty, word limit, plain text, required keywords, no filler phrases;
                    optionally an LLM critic for faithfulness, only after the code checks pass)
      3. refiner  (one task: fix the listed problems), then back to 2; after AI.AGENTS.MAX_ROUNDS
                  drafts without approval the run pauses ("limit"): continue gives it as many rounds
                  again, close keeps the last draft as a partial answer

    Each agent has ONE small job and the code checks every output. That is the point of the sample:
    on a 7B local model one big prompt ("summarize in N words, plain text, mention X and Y, check
    yourself") passed review 1 time in 5; splitting it like this passed 7 times in 8.

    It is a job of the durable queue with a checkpoint per step: a run that stops in the middle
    (a pause, a crash of its worker) goes on from its last step without doing any step twice.
    The instructions of the drafter and the refiner are prompts of the registry
    (tenshi/ai/prompts/seeds/ai.sample.*.md): each step records the version it used, and keeps it when the run goes on.
*/

export const DRAFT_VERIFY_REFINE = "draft-verify-refine";

/** Writes the first draft (its instructions are the prompt ai.sample.drafter of the registry). */
export const DRAFTER: AgentDefinition = {
    name: "drafter",
    profile: "fast",
    prompt: { key: "ai.sample.drafter" },
};

/** Fixes a draft with the problems the verifiers found (the prompt ai.sample.refiner). */
export const REFINER: AgentDefinition = {
    name: "refiner",
    profile: "fast",
    prompt: { key: "ai.sample.refiner" },
};

/** Phrases a summary must never contain (they show the model talking about itself). */
const FILLER_PHRASES = ["as an ai", "here is", "here's", "i cannot", "lorem ipsum"];

/** The task the drafter receives. */
export function draftTask(text: string, maxWords: number, keywords: string[]): string {
    const mention = keywords.length > 0 ? `\nIt must mention: ${keywords.join(", ")}.` : "";
    return `Summarize this text in at most ${maxWords} words.${mention}\n\nText:\n<<<\n${text}\n>>>`;
}

/** The reviewers: code first; the critic only when asked (it costs tokens). */
export function draftVerifiers(maxWords: number, keywords: string[], useCritic: boolean): Verifier[] {
    const verifiers: Verifier[] = [
        Verifiers.notEmpty(),
        Verifiers.maxWords(maxWords),
        Verifiers.plainText(),
        Verifiers.mustNotInclude(FILLER_PHRASES),
    ];
    if (keywords.length > 0) {
        verifiers.push(Verifiers.mustInclude(keywords));
    }
    if (useCritic) {
        verifiers.push(llmCritic("- It only states facts that are in the original text.\n- It is clear and complete.",
                                 { name: "faithfulness-critic", profile: "smart" }));
    }
    return verifiers;
}

/** The sample agent run (the module ai registers it when it loads). */
export const draftVerifyRefineRun: AgentRunDefinition<AgentRunInput> = {
    name: DRAFT_VERIFY_REFINE,
    description: "Summarizes a text: a draft, code verifiers (and an optional critic), and refinements",
    readInput: (body) => readAgentRunInput(body, config.AI),
    describeInput: (input) => input.text,
    run: async (orchestrator, input) => {
        const review = await orchestrator.reviseUntilApproved({
            writer: DRAFTER,
            reviser: REFINER,
            input: draftTask(input.text, input.maxWords, input.keywords),
            verifiers: draftVerifiers(input.maxWords, input.keywords, input.useCritic),
            maxRounds: config.AI.AGENTS.MAX_ROUNDS,
        });
        return review.output;
    },
};
