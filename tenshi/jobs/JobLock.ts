import { createHash } from "crypto";
import type { DataSource, QueryRunner } from "typeorm";

/*
    The lock of a job between machines.

    Every machine of a deployment schedules the jobs (in each one, the first process of its cluster), so two machines would run the
    same job at the same time (a renewal charged twice). Each run of a job that is not everyInstance takes a named lock of the
    database server first, with GET_LOCK(name, 0) (like the migrations and the seeds): when another machine holds
    it, this run is skipped. The lock belongs to its connection, so it is taken and released on the same one (a QueryRunner kept for the
    run), it is released always (also when the job fails) and the server drops it by itself if the connection dies.

    With PostgreSQL the lock is an advisory lock, and with SQL Server an application lock (tenshi/persistance/Dialect/EngineConnection.ts
    translates GET_LOCK), see docs/en/modules/queue-and-jobs.md.
*/

/** The longest name MySQL and MariaDB accept for a lock. */
const MAX_LOCK_NAME = 64;

/** The name of the lock of a job: tenshi_job_<name>:<database>, shortened with a hash when it does not fit in 64 characters. */
export function jobLockName(jobName: string, database: string = ""): string {
    const full = `tenshi_job_${jobName}:${database}`;
    if (full.length <= MAX_LOCK_NAME) return full;
    return `tenshi_job_${createHash("sha1").update(full).digest("hex")}`;
}

/** The engines with a lock that has a name: GET_LOCK, which PostgreSQL and SQL Server get translated to their own. */
const WITH_LOCKS = ["mysql", "mariadb", "postgres", "mssql"];

/** Whether the engine of [dataSource] has named locks. */
export function supportsJobLock(dataSource: DataSource | null | undefined): dataSource is DataSource {
    return dataSource?.isInitialized === true && WITH_LOCKS.includes(dataSource.options.type);
}

/** A lock held by a run; release() gives it back on the connection that took it. */
export interface JobLockHandle {
    release(): Promise<void>;
}

/**
 * Tries to take the lock of job [jobName] without waiting.
 *   - a handle: this run owns the lock (call release() when it ends);
 *   - "busy": another machine (or process) holds it;
 *   - "none": there is no lock to take (the engine has no named locks, or the database is not connected): run without it.
 */
export async function acquireJobLock(dataSource: DataSource | null | undefined, jobName: string): Promise<JobLockHandle | "busy" | "none"> {
    if (!supportsJobLock(dataSource)) return "none";
    const lockName = jobLockName(jobName, String(dataSource.options.database ?? ""));
    const queryRunner: QueryRunner = dataSource.createQueryRunner();
    try {
        await queryRunner.connect();
        const rows = await queryRunner.query("SELECT GET_LOCK(?, 0) AS acquired", [lockName]);
        if (Number(rows?.[0]?.acquired) !== 1) {
            await queryRunner.release();
            return "busy";
        }
    } catch (error) {
        await queryRunner.release().catch(() => undefined);
        throw error;
    }
    let released = false;
    return {
        async release(): Promise<void> {
            if (released) return;
            released = true;
            try {
                await queryRunner.query("SELECT RELEASE_LOCK(?)", [lockName]);
            } finally {
                await queryRunner.release();
            }
        },
    };
}

/**
 * Runs [work] holding the lock of job [jobName]. Answers { ran: false } without running it when another machine holds the lock.
 * Where there is no lock to take (see acquireJobLock), [work] runs.
 */
export async function withJobLock<T>(dataSource: DataSource | null | undefined, jobName: string, work: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false }> {
    const lock = await acquireJobLock(dataSource, jobName);
    if (lock === "busy") return { ran: false };
    try {
        return { ran: true, value: await work() };
    } finally {
        if (lock !== "none") {
            await lock.release().catch(() => undefined);
        }
    }
}
