import { AIUsage } from "tenshi/ai/AITypes";
import { ToolCallRecord } from "tenshi/ai/tools/ToolLoop";
import { RunLeaseLostError } from "tenshi/ai/agents/RunErrors";
import { maskSecretsForLog } from "tenshi/utils/httpUtils";

/*
    The checkpoints of a run of agents: one per step (an agent call, a verifier check, a
    routing decision, a question to the user, a limit), with what the step received, what it gave,
    the tools it called, its tokens and its credits. The orchestrator saves each one as soon as the
    step ends (and a tool loop after every model call and every tool), so a run that goes on after a
    pause or after a crash of its worker gets the saved output instead of doing the step again.

    Where they are kept is an adapter: the database for the runs of the queue (DatabaseRunStore, in
    RunRepository.ts: ai_run_steps, only while the worker holds the lease of the run), or the memory
    (MemoryRunStore: tests and scripts). The summaries keep only the masked beginning of each output.
*/

export type StepKind = "agent" | "verifier" | "critic" | "router" | "user" | "limit";

/**
 * ok and rejected: done (rejected = a verifier found problems); failed: it threw (done again when the
 * run goes on); running: a tool loop in the middle; awaiting_approval and paused: waiting for a person.
 */
export type StepStatus = "ok" | "rejected" | "failed" | "running" | "awaiting_approval" | "paused";

/** One checkpoint. [output] is JSON: what the step gave (or the state of its tool loop while it runs). */
export interface RunStep {
    index: number;
    agent: string;
    kind: StepKind;
    round: number;
    status: StepStatus;
    summary: string;
    input: string | null;
    output: unknown;
    toolCalls: ToolCallRecord[];
    usage: AIUsage;
    credits: number;
    provider: string | null;
    model: string | null;
    durationMs: number;
    /** The prompt of the registry of its agent and its version (a run that goes on uses the same one) */
    promptKey?: string | null;
    promptVersion?: number | null;
}

/** The sums of the steps of a run, saved with each checkpoint. */
export interface RunTotals {
    steps: number;
    inputTokens: number;
    outputTokens: number;
    credits: number;
    durationMs: number;
}

/** Where the checkpoints are kept. */
export interface IRunStore {
    /**
     * Saves the checkpoint of [step] (a new step, or a newer state of the same index) with the totals of
     * the run, and answers whether the run was asked to stop (POST /cancel). Throws RunLeaseLostError
     * when this worker no longer owns the run.
     */
    save(step: RunStep, totals: RunTotals): Promise<{ cancelRequested: boolean }>;
}

/** A short, masked, one-line summary of a text. */
export function summarize(text: string, maxChars: number = 300): string {
    const line = maskSecretsForLog(String(text ?? "")).replace(/\s+/g, " ").trim();
    return line.length > maxChars ? `${line.slice(0, maxChars)}…` : line;
}

/** The text of the last agent step that ended well (the default partial result of a run that is closed). */
export function lastAgentText(steps: RunStep[]): string {
    const last = [...steps].reverse().find(step => step.kind === "agent" && step.status === "ok");
    return last ? String((last.output as { text?: unknown } | null)?.text ?? "") : "";
}

/** Keeps the checkpoints in memory (tests and scripts; a copy of each saved step). */
export class MemoryRunStore implements IRunStore {
    readonly steps = new Map<string, Map<number, RunStep>>();
    readonly totals = new Map<string, RunTotals>();
    /** Set it to stop the run at its next checkpoint (as POST /cancel does) */
    cancelRequested = false;
    /** Set it to act as a worker that lost its lease */
    leaseLost = false;

    constructor(private readonly runId: string = "memory") {}

    async save(step: RunStep, totals: RunTotals): Promise<{ cancelRequested: boolean }> {
        if (this.leaseLost) throw new RunLeaseLostError(this.runId);
        const steps = this.steps.get(this.runId) ?? new Map<number, RunStep>();
        steps.set(step.index, JSON.parse(JSON.stringify(step)));
        this.steps.set(this.runId, steps);
        this.totals.set(this.runId, { ...totals });
        return { cancelRequested: this.cancelRequested };
    }

    /** The saved steps of the run, in order. */
    savedSteps(): RunStep[] {
        return [...(this.steps.get(this.runId)?.values() ?? [])].sort((a, b) => a.index - b.index);
    }
}
