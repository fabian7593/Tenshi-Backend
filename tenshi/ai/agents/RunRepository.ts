import { EntityManager, In } from "typeorm";
import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { withTransaction } from "tenshi/persistance/Transaction";
import { quoteIdentifier } from "tenshi/persistance/MigrationHelpers";
import { usageOf } from "tenshi/ai/AITypes";
import { AiRun } from "tenshi/ai/entities/AiRun";
import { AIViewer } from "tenshi/ai/memory/ConversationStore";
import { RunLeaseLostError } from "tenshi/ai/agents/RunErrors";
import { IRunStore, RunStep, RunTotals, StepKind, StepStatus } from "tenshi/ai/agents/RunStore";

/*
    The SQL of the runs of agents (ai_runs, ai_run_steps),.

    Every change of state says from which states it may happen (WHERE status IN (...)), so two
    requests at the same moment (two "continue", a "cancel" and the worker) never both win: the
    second one changes nothing and the caller answers 409. The worker of a run writes only while it
    holds the lease of the run (lease_token, a random token it writes when it takes the run): a
    worker that was too slow and lost its job to another one can never write a checkpoint or an end.

    Multi-tenant: AiRun is a tenant entity; the reads and changes of a request add the organization
    of the request (tenantWhere). The worker reaches its run by id (inside withoutTenant) and then
    works inside runWithTenant(<the organization of the run>).
*/

/** The states a run can still move from (the job of the stuck runs watches them). */
export const OPEN_RUN_STATES = ["queued", "running"];

/** A run with its checkpoints in order. */
export interface StoredRun {
    run: AiRun;
    steps: RunStep[];
}

/** The columns a change of state may write (code of Tenshi, never of the request). */
type RunChanges = Partial<Pick<AiRun, "status" | "job_id" | "resumes" | "lease_token" | "pause_reason" | "pause_detail" | "resume_decision" |
    "budget_override" | "max_credits" | "cancel_requested" | "close_reason" | "is_partial" | "output" | "output_preview" | "error_code" | "error_message" | "finished_date">>;

function parseJson(text: string | null | undefined, fallback: unknown): any {
    if (text === null || text === undefined || text === "") return fallback;
    try {
        return JSON.parse(text);
    } catch {
        return fallback;
    }
}

/** A row of ai_run_steps as a checkpoint. */
export function stepOfRow(row: any): RunStep {
    return {
        index: Number(row.step_index), agent: String(row.agent), kind: row.kind as StepKind, round: Number(row.round),
        status: row.status as StepStatus, summary: row.summary ?? "", input: row.input ?? null, output: parseJson(row.output, null),
        toolCalls: parseJson(row.tool_calls, []), usage: usageOf(Number(row.input_tokens), Number(row.output_tokens)),
        credits: Number(row.credits ?? 0), provider: row.provider ?? null, model: row.model ?? null, durationMs: Number(row.duration_ms ?? 0),
        promptKey: row.prompt_key ?? null, promptVersion: row.prompt_version === null || row.prompt_version === undefined ? null : Number(row.prompt_version),
    };
}

export class RunRepository extends GenericRepository {

    constructor() {
        super(AiRun);
    }

    /**
     * The organization of the request, for the condition "(? IS NULL OR tenant_id = ?)": null in
     * single mode and inside withoutTenant (no filter).
     */
    private tenantOrNull(): string | null {
        const tenant = this.tenantWhere() as Record<string, string> | null;
        return tenant ? Object.values(tenant)[0] : null;
    }

    //*************************************** */
    //   Reading
    //*************************************** */

    /** The run [id] with its steps when the viewer may read it (owner or super admin), null otherwise (as if it did not exist). */
    async findOwned(id: string, viewer: AIViewer): Promise<StoredRun | null> {
        if (typeof id !== "string" || id.trim() === "") return null;
        const where: Record<string, unknown> = { id };
        if (!viewer.isAdmin) where.user_id = viewer.userId;
        const run: AiRun | null = (await this.findByOptions(false, false, { where })) ?? null;
        if (run === null) return null;
        return { run, steps: await this.stepsOf(id) };
    }

    /** A page of the runs of the viewer (every run for the super admin), the newest first. */
    async page(viewer: AIViewer, page: number, size: number, status: string | null): Promise<{ rows: AiRun[]; total: number }> {
        const where: Record<string, unknown> = {};
        if (!viewer.isAdmin) where.user_id = viewer.userId;
        if (status) where.status = status;
        const rows: AiRun[] = await this.findByOptions(false, true, { where, order: { created_date: "DESC", id: "ASC" }, skip: (page - 1) * size, take: size });
        const counted = await this.count(false, { where });
        return { rows, total: counted?.total ?? rows.length };
    }

    /** The run [id] for its worker (no filter: the caller runs inside withoutTenant). */
    async findForWorker(id: string, transaction?: EntityManager): Promise<AiRun | null> {
        const manager = transaction ?? await this.getEntityManager();
        return manager.findOne(AiRun, { where: { id } });
    }

    /** 3.1.23: the runs of [ids] that belong to [userId] (the ones of the messages of a conversation). */
    async ofUser(userId: string, ids: string[]): Promise<AiRun[]> {
        if (ids.length === 0) return [];
        return this.findByOptions(false, true, { where: { id: In(ids), user_id: userId }, order: { created_date: "ASC" } });
    }

    /** 3.1.27: the run of [userId] here that does now the same work as [input] (queued or running), or null. */
    async sameOpen(userId: string, name: string, input: string, knowledge: string | null = null): Promise<string | null> {
        const rows: AiRun[] = await this.findByOptions(false, true, { where: { user_id: userId, name, status: In(["queued", "running"]) }, order: { created_date: "DESC" }, take: 20 });
        return rows.find(row => row.input === input && (row.knowledge ?? null) === knowledge)?.id ?? null;
    }

    /** The checkpoints of a run, in order. */
    async stepsOf(runId: string): Promise<RunStep[]> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT * FROM ai_run_steps WHERE run_id = ? ORDER BY step_index", [runId]);
        return rows.map(stepOfRow);
    }

    //*************************************** */
    //   Changes of state
    //*************************************** */

    /** A new run (its organization is the one of the request). */
    async insertRun(run: Partial<AiRun>): Promise<AiRun> {
        return this.add(Object.assign(new AiRun(), run));
    }

    /**
     * Moves the run [id] from one of [from] with [changes]. With [leaseToken], only while that worker
     * holds the run. false = it was in another state (or another worker has it): nothing changed.
     */
    async moveRun(id: string, from: string[], changes: RunChanges, leaseToken: string | null = null, manager?: EntityManager): Promise<boolean> {
        const target = manager ?? await this.getEntityManager();
        const columns = Object.keys(changes);
        const tenant = this.tenantOrNull();
        // The columns are the keys of RunChanges written by the code, each one through quoteIdentifier; every value is a parameter
        const sets = [...columns.map(column => `${quoteIdentifier(column)} = ?`), "`updated_date` = ?"].join(", ");
        const result = await target.query(
            "UPDATE ai_runs SET " + sets + " WHERE id = ? AND status IN (?) AND (? IS NULL OR lease_token = ?) AND (? IS NULL OR tenant_id = ?)",
            [...columns.map(column => (changes as any)[column]), new Date(), id, from, leaseToken, leaseToken, tenant, tenant]);
        return Number(result?.affectedRows ?? 0) === 1;
    }

    /** The worker [jobId] takes the run (queued, or running after a crash) with a new lease token. */
    async claim(id: string, jobId: number, leaseToken: string): Promise<boolean> {
        const manager = await this.getEntityManager();
        const result = await manager.query(
            "UPDATE ai_runs SET status = 'running', lease_token = ?, updated_date = ? WHERE id = ? AND job_id = ? AND status IN (?)",
            [leaseToken, new Date(), id, jobId, OPEN_RUN_STATES]);
        return Number(result?.affectedRows ?? 0) === 1;
    }

    /** POST /cancel of a run that works: it stops at its next step. */
    async requestCancel(id: string): Promise<boolean> {
        const manager = await this.getEntityManager();
        const tenant = this.tenantOrNull();
        const result = await manager.query("UPDATE ai_runs SET cancel_requested = 1, updated_date = ? WHERE id = ? AND status IN (?) AND (? IS NULL OR tenant_id = ?)",
            [new Date(), id, OPEN_RUN_STATES, tenant, tenant]);
        return Number(result?.affectedRows ?? 0) === 1;
    }

    /**
     * The checkpoint of one step and the totals of the run, in one transaction, only while the worker
     * holds [leaseToken] (RunLeaseLostError otherwise). Answers whether the run was asked to stop.
     */
    async saveCheckpoint(runId: string, leaseToken: string | null, step: RunStep, totals: RunTotals): Promise<{ cancelRequested: boolean }> {
        return withTransaction(async (manager) => {
            const [run] = await manager.query("SELECT lease_token, cancel_requested FROM ai_runs WHERE id = ? FOR UPDATE", [runId]);
            if (!run || run.lease_token !== leaseToken) throw new RunLeaseLostError(runId);
            await manager.query(
                "INSERT INTO ai_run_steps (run_id, step_index, agent, kind, round, status, summary, input, output, tool_calls, provider, model, " +
                "prompt_key, prompt_version, input_tokens, output_tokens, credits, duration_ms, created_date, updated_date) " +
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
                "ON DUPLICATE KEY UPDATE agent = VALUES(agent), kind = VALUES(kind), round = VALUES(round), status = VALUES(status), summary = VALUES(summary), " +
                "input = VALUES(input), output = VALUES(output), tool_calls = VALUES(tool_calls), provider = VALUES(provider), model = VALUES(model), " +
                "prompt_key = VALUES(prompt_key), prompt_version = VALUES(prompt_version), " +
                "input_tokens = VALUES(input_tokens), output_tokens = VALUES(output_tokens), credits = VALUES(credits), duration_ms = VALUES(duration_ms), " +
                "updated_date = VALUES(updated_date)",
                [runId, step.index, step.agent.slice(0, 100), step.kind, step.round, step.status, step.summary, step.input,
                 JSON.stringify(step.output ?? null), JSON.stringify(step.toolCalls ?? []), step.provider?.slice(0, 50) ?? null, step.model?.slice(0, 150) ?? null,
                 step.promptKey?.slice(0, 150) ?? null, step.promptVersion ?? null,
                 step.usage.inputTokens, step.usage.outputTokens, Math.max(0, Math.round(step.credits)), Math.max(0, Math.round(step.durationMs)),
                 new Date(), new Date()]);
            await manager.query(
                "UPDATE ai_runs SET steps = ?, input_tokens = ?, output_tokens = ?, credits = ?, duration_ms = ?, updated_date = ? WHERE id = ?",
                [totals.steps, totals.inputTokens, totals.outputTokens, Math.max(0, Math.round(totals.credits)), Math.max(0, Math.round(totals.durationMs)),
                 new Date(), runId]);
            return { cancelRequested: Number(run.cancel_requested) === 1 };
        });
    }

    //*************************************** */
    //   The job of the stuck runs
    //*************************************** */

    /**
     * The open runs (queued, running) that nobody will take again: their job ended (succeeded, dead,
     * canceled) or does not exist. [before]: only the ones that did not move since (a grace period).
     */
    async orphanRuns(before: Date, limit: number): Promise<Array<{ id: string; job_status: string | null; last_error: string | null; cancel_requested: number }>> {
        const manager = await this.getEntityManager();
        return manager.query(
            "SELECT r.id, j.status AS job_status, j.last_error, r.cancel_requested FROM ai_runs r LEFT JOIN jobs j ON j.id = r.job_id " +
            "WHERE r.status IN (?) AND r.updated_date < ? AND (j.id IS NULL OR j.status IN ('succeeded', 'dead', 'canceled')) ORDER BY r.updated_date LIMIT ?",
            [OPEN_RUN_STATES, before, limit]);
    }

    /**
     * The open runs that made no progress since [before] and whose job waits (pending, failed) or whose
     * worker stopped answering (running with its lease over): nobody works on them now.
     */
    async stalledRuns(before: Date, now: Date, limit: number): Promise<Array<{ id: string; job_id: number | null; job_status: string | null }>> {
        const manager = await this.getEntityManager();
        return manager.query(
            "SELECT r.id, r.job_id, j.status AS job_status FROM ai_runs r JOIN jobs j ON j.id = r.job_id " +
            "WHERE r.status IN (?) AND r.updated_date < ? AND (j.status IN ('pending', 'failed') OR (j.status = 'running' AND j.locked_until < ?)) " +
            "ORDER BY r.updated_date LIMIT ?",
            [OPEN_RUN_STATES, before, now, limit]);
    }
}

/** The checkpoints of a run of the queue in ai_run_steps (only while its worker holds the lease). */
export class DatabaseRunStore implements IRunStore {
    constructor(private readonly runs: RunRepository, private readonly runId: string, private readonly leaseToken: string) {}

    save(step: RunStep, totals: RunTotals): Promise<{ cancelRequested: boolean }> {
        return this.runs.saveCheckpoint(this.runId, this.leaseToken, step, totals);
    }
}
