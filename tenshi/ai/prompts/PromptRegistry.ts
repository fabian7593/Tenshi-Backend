import type { AICallContext } from "tenshi/ai/AIClient";
import { AIChatRequest, AIMessage } from "tenshi/ai/AITypes";
import { JsonSchema } from "tenshi/ai/json/JsonSchema";
import { isFeatureEnabled, rolloutBucket } from "tenshi/features/FeatureFlags";
import { checkedPromptKey } from "tenshi/ai/prompts/PromptContent";
import { StoredPromptVersion } from "tenshi/ai/prompts/PromptRepository";
import { PromptState, promptSources, resetPromptSources } from "tenshi/ai/prompts/PromptSources";
import { PromptError, PromptValues, renderTemplate } from "tenshi/ai/prompts/PromptTemplate";

/*
    The registry of versioned prompts. The code asks for a prompt by its key instead of
    holding its text:

        const prompt = await prompts.get("support.reply").render({ company: "ACME", message }, { userId });
        const answer = await getAIClient().chat(prompt.toRequest(), prompt.context({ purpose: "support", userId }));

    render() picks the version (below), checks that every variable has a value, escapes what came from
    the user (see PromptTemplate.ts) and gives the text, the model, temperature and schema of that
    version. prompt.context() adds the key and the version to the context of the call, so ai_usage (and
    the step of a run, F1) records which version answered.

    Which version answers:
      - selection.version: that one (a run that goes on keeps the version it started with; an eval of a draft);
      - an A/B experiment of the prompt (module prompts): the version B for the users its feature flag
        is on for (experiment_flag) or for experiment_percent % of the users. The same subject (the
        user, or the run: selection.subject) always gets the same version: a hash of the key and the
        subject, the one of the feature flags. Without a user nor a subject each call decides alone;
      - else the active version.
    The tables of the module prompts are read first (when it is on and the database is connected), and
    the seed files of the project (version 0) after them: see PromptSources.ts.
*/

/** Who a prompt is rendered for, and an optional fixed version. */
export interface PromptSelection {
    /** The user of the call: its bucket of the A/B test and its feature flags */
    userId?: string | number | null;
    role?: string | null;
    /** What keeps one choice of the A/B test (default the user; a run passes its id) */
    subject?: string | null;
    /** This version and no other (0 = the seed file) */
    version?: number | null;
    /** The active version even while an A/B test runs (the evals measure one version at a time) */
    ignoreExperiment?: boolean;
}

/** Which version a call used, and why. */
export interface PromptUse {
    key: string;
    version: number;
    /** active, experiment (the version B of an A/B test) or pinned (selection.version) */
    variant: "active" | "experiment" | "pinned";
    /** database (module prompts) or file (a seed file read without it) */
    origin: "database" | "file";
}

/** A prompt ready to send. */
export interface RenderedPrompt extends PromptUse {
    text: string;
    model: string | null;
    temperature: number | null;
    outputSchema: JsonSchema | null;
    /**
     * The chat request: with [input], the prompt is the system prompt and [input] the user message (or
     * the messages); without it, the prompt is the user message. [extra] overrides any field.
     */
    toRequest(input?: string | AIMessage[] | null, extra?: Partial<AIChatRequest>): AIChatRequest;
    /** [context] with the key and the version of this prompt (recorded in ai_usage) */
    context<T extends AICallContext>(context: T): T;
}

/** Whether the version B of [experiment] answers for [selection]. */
export function usesExperiment(key: string, experiment: NonNullable<PromptState["experiment"]>, selection: PromptSelection): boolean {
    const userId = selection.userId === undefined || selection.userId === null ? null : String(selection.userId);
    if (experiment.flag) {
        return isFeatureEnabled(experiment.flag, { id: userId, role: selection.role ?? null });
    }
    if (experiment.percent <= 0) return false;
    if (experiment.percent >= 100) return true;
    const subject = selection.subject ?? userId;
    const bucket = subject !== null ? rolloutBucket(`prompt:${key}`, subject) : Math.random() * 100;
    return bucket < experiment.percent;
}

/** The text and settings of a version with its values, ready to send. */
function renderedOf(version: StoredPromptVersion, use: PromptUse, values: PromptValues): RenderedPrompt {
    const text = renderTemplate(version.template, values);
    return {
        ...use, text, model: version.model, temperature: version.temperature, outputSchema: version.outputSchema,
        toRequest(input?: string | AIMessage[] | null, extra: Partial<AIChatRequest> = {}): AIChatRequest {
            const settings: Partial<AIChatRequest> = {
                ...(version.model ? { model: version.model } : {}),
                ...(version.temperature !== null ? { temperature: version.temperature } : {}),
            };
            if (input === undefined || input === null) {
                return { ...settings, messages: [{ role: "user", content: text }], ...extra };
            }
            const messages: AIMessage[] = typeof input === "string" ? [{ role: "user", content: input }] : [...input];
            return { ...settings, system: text, messages, ...extra };
        },
        context<T extends AICallContext>(context: T): T {
            return { ...context, prompt: { key: use.key, version: use.version } };
        },
    };
}

/** One prompt of the registry (prompts.get(key)): nothing is read until it is resolved or rendered. */
export class PromptHandle {
    readonly key: string;

    constructor(key: string) {
        this.key = checkedPromptKey(key);
    }

    /** The version that answers for [selection] (see the top of the file). PromptError "not_found" when there is none. */
    async resolve(selection: PromptSelection = {}): Promise<{ version: StoredPromptVersion; use: PromptUse }> {
        const pinned = selection.version !== undefined && selection.version !== null;
        for (const source of promptSources()) {
            if (pinned) {
                const version = await source.version(this.key, Number(selection.version));
                if (version) return { version, use: { key: this.key, version: version.version, variant: "pinned", origin: source.name } };
                continue;
            }
            const state = await source.state(this.key);
            if (state?.experiment && !selection.ignoreExperiment && usesExperiment(this.key, state.experiment, selection)) {
                return { version: state.experiment.version, use: { key: this.key, version: state.experiment.version.version, variant: "experiment", origin: source.name } };
            }
            if (state?.active) {
                return { version: state.active, use: { key: this.key, version: state.active.version, variant: "active", origin: source.name } };
            }
        }
        throw new PromptError("not_found", pinned
            ? `The prompt "${this.key}" has no version ${selection.version}`
            : `The prompt "${this.key}" has no published version (add a file ${this.key}.md to AI.PROMPTS.SEED_DIRS, or publish one with POST /prompts)`);
    }

    /** The prompt with [values] for [selection]: the version chosen, its variables checked and filled. */
    async render(values: PromptValues = {}, selection: PromptSelection = {}): Promise<RenderedPrompt> {
        const { version, use } = await this.resolve(selection);
        return renderedOf(version, use, values);
    }
}

/** The registry of prompts of the application. */
export const prompts = {
    /** The prompt [key] ("support.reply"); throws PromptError "invalid" for a badly written key. */
    get(key: string): PromptHandle {
        return new PromptHandle(key);
    },
};

/** Reads the seed files again on the next use (tests, or after changing AI.PROMPTS.SEED_DIRS). */
export function resetPromptRegistry(): void {
    resetPromptSources();
}
