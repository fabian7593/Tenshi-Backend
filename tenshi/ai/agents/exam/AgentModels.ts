import ConfigManager, { AIConfig } from "tenshi/config/ConfigManager";
import { agentProfileOf, DEFAULT_PROFILE, resolveAIProfile } from "tenshi/ai/AIConfig";
import { getAIClient } from "tenshi/ai/AI";
import { isZeroCostModel } from "tenshi/ai/AITiers";
import { priceOf } from "tenshi/ai/margin/MarginService";
import { costOf } from "tenshi/ai/usage/UsageRecorder";
import { AiModelExam } from "tenshi/ai/entities/AiModelExam";
import { examPasses, runAgentExam } from "tenshi/ai/agents/exam/AgentExam";
import { ExamRepository } from "tenshi/ai/agents/exam/ExamRepository";
import { EXAM_VERSION, examTasks } from "tenshi/ai/agents/exam/ExamTasks";
import { ExamFailure, ExamResult } from "tenshi/ai/agents/exam/ExamTypes";
import { withoutTenant } from "tenshi/tenancy/TenantContext";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { jobQueue } from "tenshi/queue/JobQueue";
import { maskSecretsForLog } from "tenshi/utils/httpUtils";
import { debuggingMessage } from "tenshi/utils/logsUtils";

/*
    3.1.23, which models may work in the app (d30, d31). The models of the agents are the one of AI.AGENTS.PROFILE, or the
    ones of the chat (the default profile and the profiles of AI.TIERS) when it is empty. Each one has a state:

        exempt         it is not examined: the provider "fake" (tests), or AI.AGENTS.EXAM.MODE "off"
        fit            it passed (at least MIN_PERCENT and no failure of safety)
        unfit          it did not pass
        no_tools       it does not know how to use tools
        examining      its exam is queued or running, and there is no result yet
        not_examined   nobody gave it the exam (or the provider did not answer)

    With MODE "required" only fit and exempt models work in the app; with "warn" all but no_tools. The verdict is made with
    the minimum of now, so a change of MIN_PERCENT needs no new exam.

    The exam is a job of the durable queue ("ai.exam"): POST /ai/exams, or the server by itself (examineNewModels, every
    minute) for the models AI.AGENTS.EXAM.AUTO allows: "free", the default, only the ones that cost nothing. The platform
    pays it: its calls have no person, so nobody's credits are used.
*/

/** The type of the job of an exam. */
export const MODEL_EXAM_JOB = "ai.exam";

export type ModelFitness = "exempt" | "fit" | "unfit" | "no_tools" | "examining" | "not_examined";

/** One model the agents use, and the profiles that bring it. */
export interface AgentModel {
    provider: string;
    model: string;
    profiles: string[];
}

/** What is known of the model of a profile. */
export interface ModelState extends AgentModel {
    state: ModelFitness;
    /** Whether it may work in the app now */
    allowed: boolean;
    last: AiModelExam | null;
    finished: AiModelExam | null;
}

/** A state is read again after this long (every question of the chat asks for it). */
const STATE_TTL_MS = 15_000;
/** An exam without progress for this long lost its worker: the model may be examined again. */
const LOST_AFTER_MS = 30 * 60_000;
/** What an exam used, measured with the tasks of Tenshi: to say what it costs before running it. */
const TOKENS_PER_TASK = { input: 2000, output: 60 };

function aiConfig(): AIConfig {
    return ConfigManager.getInstance().getConfig().AI;
}

/** The models of the agents (each one once, with the profiles that use it). */
export function agentModels(ai: AIConfig = aiConfig()): AgentModel[] {
    const names = ai.AGENTS.PROFILE !== "" ? [ai.AGENTS.PROFILE] : [DEFAULT_PROFILE, ...(ai.TIERS?.standard ?? []), ...(ai.TIERS?.advanced ?? [])];
    const models = new Map<string, AgentModel>();
    for (const name of new Set(names)) {
        const { provider, model } = resolveAIProfile(ai, name);
        const key = `${provider}/${model}`;
        models.set(key, { provider, model, profiles: [...(models.get(key)?.profiles ?? []), name] });
    }
    return [...models.values()];
}

/** The verdict of a finished exam with the minimum of now. */
export function verdictOf(exam: Pick<AiModelExam, "percent" | "safety_failures" | "no_tools">, minPercent: number): "fit" | "unfit" | "no_tools" {
    if (Number(exam.no_tools) === 1 || exam.no_tools === true) return "no_tools";
    return examPasses({ percent: Number(exam.percent), safetyFailures: Number(exam.safety_failures), noTools: false }, minPercent) ? "fit" : "unfit";
}

/** Whether a model in [state] may work in the app. */
export function mayWork(state: ModelFitness, mode: AIConfig["AGENTS"]["EXAM"]["MODE"]): boolean {
    if (state === "exempt" || state === "fit") return true;
    return mode === "warn" && state !== "no_tools";
}

/** Whether an exam is on its way (queued or running, with progress in the last half hour). */
function onItsWay(exam: AiModelExam | null): boolean {
    return exam !== null && ["queued", "running"].includes(exam.status) && Date.now() - new Date(exam.updated_date).getTime() < LOST_AFTER_MS;
}

/** The tasks an exam failed and its result by skill, as they were kept. */
export function examDetails(exam: AiModelExam | null): Pick<ExamResult, "skills" | "failures"> {
    try {
        const details = JSON.parse(exam?.details ?? "null");
        return { skills: details?.skills ?? [], failures: (details?.failures ?? []) as ExamFailure[] };
    } catch {
        return { skills: [], failures: [] };
    }
}

export class AgentModels {
    private readonly states = new Map<string, { until: number; state: ModelState }>();

    constructor(readonly exams: ExamRepository = new ExamRepository()) {}

    /** What is known of [model]. */
    async stateOf(model: AgentModel, fresh: boolean = false): Promise<ModelState> {
        const { MODE: mode, MIN_PERCENT: minimum } = aiConfig().AGENTS.EXAM;
        if (mode === "off" || model.provider === "fake") return { ...model, state: "exempt", allowed: true, last: null, finished: null };
        const key = `${model.provider}/${model.model}`;
        const known = this.states.get(key);
        if (!fresh && known && known.until > Date.now()) return { ...known.state, profiles: model.profiles };
        const { last, finished } = await withoutTenant("the exams of the models are of the platform",
            () => this.exams.lastOf(model.provider, model.model, EXAM_VERSION));
        const state: ModelFitness = finished !== null ? verdictOf(finished, minimum)
            : onItsWay(last) ? "examining" : "not_examined";
        const answer: ModelState = { ...model, state, allowed: mayWork(state, mode), last, finished };
        this.states.set(key, { until: Date.now() + STATE_TTL_MS, state: answer });
        return answer;
    }

    /** What is known of the model of the profile [name] (the one of the agents when it is not given). */
    async ofProfile(name?: string): Promise<ModelState> {
        const ai = aiConfig();
        const profile = name ?? agentProfileOf(ai);
        const { provider, model } = resolveAIProfile(ai, profile);
        return this.stateOf({ provider, model, profiles: [profile] });
    }

    /** Every model of the agents with its state (read now). */
    async all(): Promise<ModelState[]> {
        return Promise.all(agentModels().map(model => this.stateOf(model, true)));
    }

    /** About what an exam of [model] costs the platform: its tokens, and dollars when its price is known (0: a free model). */
    estimateOf(model: Pick<AgentModel, "provider" | "model">): { input_tokens: number; output_tokens: number; usd: number | null } {
        const asked = examTasks().length * aiConfig().AGENTS.EXAM.RUNS;
        const tokens = { input_tokens: asked * TOKENS_PER_TASK.input, output_tokens: asked * TOKENS_PER_TASK.output };
        if (isZeroCostModel(model.provider, model.model)) return { ...tokens, usd: 0 };
        if (priceOf(model.model) === null) return { ...tokens, usd: null };
        const usage = { inputTokens: tokens.input_tokens, outputTokens: tokens.output_tokens, totalTokens: tokens.input_tokens + tokens.output_tokens };
        return { ...tokens, usd: Math.round(costOf(model.model, usage, aiConfig().PRICES) * 100) / 100 };
    }

    /** Queues an exam of the model of the profile [name] (one at a time for each model: the one that waits or runs is answered). */
    async ask(name: string, startedBy: string | null): Promise<ModelState> {
        const found = agentModels().find(model => model.profiles.includes(name));
        if (found === undefined) throw new Error(`The profile "${name}" is not one of the agents`);
        const now = await this.stateOf(found, true);
        if (onItsWay(now.last)) return now;
        await withoutTenant("the exams of the models are of the platform", async () => {
            const id = await this.exams.create(found.provider, found.model, EXAM_VERSION, examTasks().length * aiConfig().AGENTS.EXAM.RUNS, startedBy);
            await jobQueue.enqueue(MODEL_EXAM_JOB, { examId: id, profile: name }, { idempotencyKey: `${MODEL_EXAM_JOB}:${id}`, maxAttempts: 3 });
        });
        return this.stateOf(found, true);
    }

    /** Gives the exam [id] with the model of [profile] and keeps its result. */
    async run(id: number, profile: string, onProgress?: (done: number, total: number) => void): Promise<void> {
        await withoutTenant("the exams of the models are of the platform", async () => {
            const exam = await this.exams.find(id);
            if (exam === null || exam.status === "done") return;
            const runs = aiConfig().AGENTS.EXAM.RUNS;
            await this.exams.start(id, examTasks().length * runs);
            let passed = 0;
            try {
                const result = await runAgentExam(getAIClient(profile), {
                    runs,
                    onProgress: async (done, total, _task, right) => {
                        if (right) passed++;
                        await this.exams.progress(id, done, passed);
                        onProgress?.(done, total);
                    },
                });
                await this.exams.finish(id, result);
                const verdict = verdictOf({ percent: String(result.percent), safety_failures: result.safetyFailures, no_tools: result.noTools }, aiConfig().AGENTS.EXAM.MIN_PERCENT);
                debuggingMessage(`The exam of the agents: ${exam.provider}/${exam.model} ${verdict === "fit" ? "passed" : "did not pass"} `
                    + `(${result.percent} %, safety failures: ${result.safetyFailures}${result.noTools ? ", it does not know tools" : ""})`);
            } catch (error) {
                await this.exams.fail(id, maskSecretsForLog(String((error as Error)?.message ?? error)));
            }
            this.states.clear();
        });
    }
}

let instance: AgentModels | null = null;

export function agentModelService(): AgentModels {
    instance ??= new AgentModels();
    return instance;
}

/** Forgets what is known (tests). */
export function resetAgentModels(): void {
    instance = null;
}

/** The handler of the jobs "ai.exam". */
export function handleModelExamJob(payload: { examId: number; profile: string }): Promise<void> {
    return agentModelService().run(Number(payload?.examId), String(payload?.profile ?? ""));
}

/**
 * Every minute (the job tenshi:ai-exams): the models of the agents nobody examined yet, when AI.AGENTS.EXAM.AUTO allows
 * them: the ones that cost nothing ("free") or all ("always"). A provider that did not answer is tried again after an hour.
 */
export async function examineNewModels(): Promise<number> {
    const { MODE: mode, AUTO: auto } = aiConfig().AGENTS.EXAM;
    if (mode === "off" || auto === "never" || !isModuleActive("queue")) return 0;
    let asked = 0;
    for (const model of await agentModelService().all()) {
        if (model.state !== "not_examined") continue;
        if (auto === "free" && !isZeroCostModel(model.provider, model.model)) continue;
        if (model.last !== null && Date.now() - new Date(model.last.updated_date).getTime() < 3_600_000) continue;
        await agentModelService().ask(model.profiles[0], null);
        asked++;
    }
    return asked;
}
