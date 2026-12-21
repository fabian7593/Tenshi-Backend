import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { Job, JobStatus } from "tenshi/entity/Job";
import { ListQuery, applyListQuery } from "tenshi/generics/ListQuery";
import { maskSecretsForLog } from "tenshi/utils/httpUtils";
import { SelectQueryBuilder } from "typeorm";
import { STATUSES_OF, TaskState } from "tenshi/queue/TaskKinds";

/*
    The SQL of the durable queue (table jobs). Every write that changes who owns a job has the owner
    in its WHERE, so a worker that lost its lease (it was too slow, another worker took the job) can
    never mark that job as done or failed.

    How a job is taken, safely with many processes (claim):

        BEGIN
          SELECT ... WHERE status IN ('pending','failed') AND run_at <= now   LIMIT n  FOR UPDATE SKIP LOCKED
          (when that gave fewer than n)
          SELECT ... WHERE status = 'running' AND locked_until < now          LIMIT m  FOR UPDATE SKIP LOCKED
          UPDATE jobs SET status = 'running', locked_by = <me>, locked_until = <now + lease>, attempts + 1
        COMMIT

    FOR UPDATE locks the rows it returns; SKIP LOCKED makes another worker that runs the same SELECT at
    the same moment skip those rows instead of waiting for them (MariaDB 10.6+, MySQL 8). So two workers
    never take the same job, and neither waits for the other.

    Why no ORDER BY: with FOR UPDATE, the database locks every row it READS. An ORDER BY that needs a
    sort reads (and locks) every ready job before sorting, so a second worker would find them all locked
    and take nothing. Without it, the index (status, run_at) is read in order and the reading stops
    after n rows: the oldest ready jobs come first anyway, and only those n rows are locked.

    Times are computed in JavaScript and passed as parameters (never NOW() of the database), like
    tenshi/security/AuthTicketRepository.ts.
*/

/** What enqueue() writes. */
export interface NewJob {
    queue: string;
    type: string;
    payload: unknown;
    maxAttempts: number;
    runAt: Date;
    idempotencyKey: string | null;
    /** Who started it and in which company (a task of a person); null for the work of the system */
    userId?: string | null;
    organizationId?: string | null;
    title?: string | null;
}

/** Filters of the admin listing (GET /jobs). */
export interface JobFilters {
    status?: string | null;
    /** A state in words (more than one status: "waiting" is pending or failed; "failed" is dead, or ended well with a failed outcome) */
    state?: TaskState | null;
    /** Only the tasks started in this company */
    organizationId?: string | null;
    type?: string | null;
    queue?: string | null;
    from?: Date | null;
    to?: Date | null;
    /** The sort, search and filters of the list convention (ListQuery.ts) */
    list?: ListQuery | null;
}

/** MySQL / MariaDB "duplicate entry" (a unique index). */
export function isDuplicateKeyError(error: any): boolean {
    return error?.code === "ER_DUP_ENTRY" || Number(error?.errno) === 1062 ||
        error?.driverError?.code === "ER_DUP_ENTRY" || Number(error?.driverError?.errno) === 1062;
}

/** The error of a failed attempt as it is stored: masked and short. */
export function errorText(error: unknown): string {
    return maskSecretsForLog(String((error as any)?.message ?? error)).slice(0, 2000);
}

export class JobRepository extends GenericRepository {

    /** withManager(manager) (from GenericRepository) gives a copy that works inside a transaction of the caller. */
    constructor() {
        super(Job);
    }

    /**
     * Inserts a job. With an idempotency key that is already used, nothing is inserted and the job of
     * that key is returned (created = false).
     */
    async insert(job: NewJob): Promise<{ job: Job; created: boolean }> {
        const manager = await this.getEntityManager();
        const now = new Date();
        try {
            const saved = await manager.save(Job, Object.assign(new Job(), {
                queue: job.queue,
                type: job.type,
                payload: JSON.stringify(job.payload ?? null),
                status: "pending" as JobStatus,
                attempts: 0,
                max_attempts: job.maxAttempts,
                run_at: job.runAt,
                locked_by: null,
                locked_until: null,
                last_error: null,
                idempotency_key: job.idempotencyKey,
                user_id: job.userId ?? null,
                organization_id: job.organizationId ?? null,
                title: job.title ?? null,
                created_date: now,
                updated_date: now,
                finished_at: null,
            }));
            return { job: saved, created: true };
        } catch (error) {
            if (job.idempotencyKey !== null && isDuplicateKeyError(error)) {
                const existing = await manager.findOne(Job, { where: { idempotency_key: job.idempotencyKey } });
                if (existing) return { job: existing, created: false };
            }
            throw error;
        }
    }

    /**
     * Takes up to [limit] jobs of [types] for [workerId] (see the comment at the top). A job whose lease
     * expired after its last attempt goes to "dead" instead of running again.
     */
    async claim(workerId: string, types: string[], limit: number, leaseSeconds: number, now: Date = new Date()): Promise<Job[]> {
        if (types.length === 0 || limit <= 0) return [];
        await this.ready();
        const lockedUntil = new Date(now.getTime() + leaseSeconds * 1000);

        const claimedIds = await this.getDataSource().transaction(async (manager) => {
            type Candidate = { id: number; status: string; attempts: number; max_attempts: number };
            const rows: Candidate[] = await manager.query(
                "SELECT id, status, attempts, max_attempts FROM jobs " +
                "WHERE status IN ('pending', 'failed') AND run_at <= ? AND type IN (?) LIMIT ? FOR UPDATE SKIP LOCKED",
                [now, types, Math.floor(limit)]);
            if (rows.length < limit) {
                // The jobs of a worker that stopped answering (its lease ended)
                rows.push(...await manager.query(
                    "SELECT id, status, attempts, max_attempts FROM jobs " +
                    "WHERE status = 'running' AND locked_until < ? AND type IN (?) LIMIT ? FOR UPDATE SKIP LOCKED",
                    [now, types, Math.floor(limit) - rows.length]) as Candidate[]);
            }

            const exhausted = rows.filter(row => row.status === "running" && Number(row.attempts) >= Number(row.max_attempts)).map(row => row.id);
            const runnable = rows.filter(row => !exhausted.includes(row.id)).map(row => row.id);

            if (exhausted.length > 0) {
                await manager.query(
                    "UPDATE jobs SET status = 'dead', locked_by = NULL, locked_until = NULL, finished_at = ?, " +
                    "last_error = 'the worker stopped answering during the last attempt (lease expired)' WHERE id IN (?)",
                    [now, exhausted]);
            }
            if (runnable.length > 0) {
                await manager.query(
                    "UPDATE jobs SET status = 'running', locked_by = ?, locked_until = ?, attempts = attempts + 1 WHERE id IN (?)",
                    [workerId, lockedUntil, runnable]);
            }
            return runnable;
        });

        if (claimedIds.length === 0) return [];
        const manager = await this.getEntityManager();
        const jobs = await manager.query("SELECT * FROM jobs WHERE id IN (?) ORDER BY run_at, id", [claimedIds]);
        return jobs.map((row: any) => Object.assign(new Job(), row));
    }

    /** Extends the lease of a job this worker still owns (long jobs call it while they run). */
    async extendLease(id: number, workerId: string, until: Date): Promise<boolean> {
        const manager = await this.getEntityManager();
        const result = await manager.query(
            "UPDATE jobs SET locked_until = ? WHERE id = ? AND locked_by = ? AND status = 'running'", [until, id, workerId]);
        return Number(result?.affectedRows ?? 0) === 1;
    }

    /** The job ended well. false when this worker no longer owned it. */
    async complete(id: number, workerId: string, now: Date = new Date()): Promise<boolean> {
        const manager = await this.getEntityManager();
        const result = await manager.query(
            "UPDATE jobs SET status = 'succeeded', locked_until = NULL, finished_at = ?, last_error = NULL " +
            "WHERE id = ? AND locked_by = ? AND status = 'running'", [now, id, workerId]);
        return Number(result?.affectedRows ?? 0) === 1;
    }

    /**
     * The attempt failed: with [retryAt] the job runs again then ("failed"), without it the job is
     * "dead". false when this worker no longer owned it.
     */
    async fail(id: number, workerId: string, error: string, retryAt: Date | null, now: Date = new Date()): Promise<boolean> {
        const manager = await this.getEntityManager();
        const result = retryAt !== null
            ? await manager.query(
                "UPDATE jobs SET status = 'failed', run_at = ?, locked_until = NULL, last_error = ? " +
                "WHERE id = ? AND locked_by = ? AND status = 'running'", [retryAt, error, id, workerId])
            : await manager.query(
                "UPDATE jobs SET status = 'dead', locked_until = NULL, last_error = ?, finished_at = ? " +
                "WHERE id = ? AND locked_by = ? AND status = 'running'", [error, now, id, workerId]);
        return Number(result?.affectedRows ?? 0) === 1;
    }

    /** A dead (or failed) job runs again from its first attempt. false when it is in another state. */
    async retry(id: number, now: Date = new Date()): Promise<boolean> {
        const manager = await this.getEntityManager();
        const result = await manager.query(
            "UPDATE jobs SET status = 'pending', attempts = 0, run_at = ?, locked_by = NULL, locked_until = NULL, finished_at = NULL " +
            "WHERE id = ? AND status IN ('dead', 'failed')", [now, id]);
        return Number(result?.affectedRows ?? 0) === 1;
    }

    /** A job that has not run yet (pending, or waiting for a retry) is canceled. false otherwise. */
    async cancel(id: number, now: Date = new Date()): Promise<boolean> {
        const manager = await this.getEntityManager();
        const result = await manager.query(
            "UPDATE jobs SET status = 'canceled', finished_at = ? WHERE id = ? AND status IN ('pending', 'failed')", [now, id]);
        return Number(result?.affectedRows ?? 0) === 1;
    }

    async findJob(id: number): Promise<Job | null> {
        const manager = await this.getEntityManager();
        return manager.findOne(Job, { where: { id } });
    }

    /** One page of jobs, the newest first, and the total. */
    async list(filters: JobFilters, page: number, size: number): Promise<{ rows: Job[]; total: number }> {
        await this.ready();
        const query = this.getRepository().createQueryBuilder("j");
        if (filters.status) query.andWhere("j.status = :status", { status: filters.status });
        if (filters.state) whereState(query, filters.state);
        if (filters.organizationId) query.andWhere("j.organization_id = :organizationId", { organizationId: filters.organizationId });
        if (filters.type) query.andWhere("j.type = :type", { type: filters.type });
        if (filters.queue) query.andWhere("j.queue = :queue", { queue: filters.queue });
        if (filters.from) query.andWhere("j.created_date >= :from", { from: filters.from });
        if (filters.to) query.andWhere("j.created_date <= :to", { to: filters.to });
        query.orderBy("j.id", "DESC");
        if (filters.list) applyListQuery(query, "j", filters.list);
        const [rows, total] = await query.skip((page - 1) * size).take(size).getManyAndCount();
        return { rows, total };
    }

    /**
     * The tasks one person started (My tasks), the newest first: only the ones of [organizationId] (null = the ones
     * started outside a company). A job of the system (no user) is never here.
     */
    async listStartedBy(userId: string, organizationId: string | null, state: TaskState | null, page: number, size: number): Promise<{ rows: Job[]; total: number }> {
        await this.ready();
        const query = this.getRepository().createQueryBuilder("j").where("j.user_id = :userId", { userId });
        if (organizationId === null) query.andWhere("j.organization_id IS NULL");
        else query.andWhere("j.organization_id = :organizationId", { organizationId });
        if (state) whereState(query, state);
        const [rows, total] = await query.orderBy("j.id", "DESC").skip((page - 1) * size).take(size).getManyAndCount();
        return { rows, total };
    }

    /** The work of a job that ended well failed as a whole ("failed"): the person reads "failed" and the filter finds it. */
    async setOutcome(id: number, outcome: "failed" | null): Promise<void> {
        const manager = await this.getEntityManager();
        await manager.query("UPDATE jobs SET outcome = ? WHERE id = ?", [outcome, id]);
    }

    /**
     * Deletes finished jobs: succeeded / canceled ones finished before [finishedBefore], dead ones
     * before [deadBefore] (null = keep them). At most 5000 rows per kind and call.
     */
    async purge(finishedBefore: Date | null, deadBefore: Date | null): Promise<number> {
        const manager = await this.getEntityManager();
        let deleted = 0;
        if (finishedBefore) {
            const result = await manager.query(
                "DELETE FROM jobs WHERE status IN ('succeeded', 'canceled') AND finished_at < ? LIMIT 5000", [finishedBefore]);
            deleted += Number(result?.affectedRows ?? 0);
        }
        if (deadBefore) {
            const result = await manager.query("DELETE FROM jobs WHERE status = 'dead' AND finished_at < ? LIMIT 5000", [deadBefore]);
            deleted += Number(result?.affectedRows ?? 0);
        }
        return deleted;
    }
}

/** The statuses (and the outcome) behind a state in words, as the condition of [query] (alias "j"). */
function whereState(query: SelectQueryBuilder<Job>, state: TaskState): void {
    if (state === "done") {
        query.andWhere("j.status = 'succeeded' AND (j.outcome IS NULL OR j.outcome <> 'failed')");
    } else if (state === "failed") {
        query.andWhere("(j.status = 'dead' OR (j.status = 'succeeded' AND j.outcome = 'failed'))");
    } else {
        query.andWhere("j.status IN (:...stateStatuses)", { stateStatuses: STATUSES_OF[state] });
    }
}
