import cron from "node-cron";
import ConfigManager from "tenshi/config/ConfigManager";
import { debuggingMessage, insertLogBackend } from "tenshi/utils/logsUtils";
import { ConstLogs, ConstStatusJson } from "tenshi/consts/Const";
import { maskSecretsForLog } from "tenshi/utils/httpUtils";
import { eventBus } from "tenshi/events/EventBus";
import type { DataSource } from "typeorm";
import { acquireJobLock } from "tenshi/jobs/JobLock";

/*
    Scheduled jobs (node-cron), generic: the application registers its own jobs.

        registerJob({ name: "purge-carts", cron: "0 3 * * *", handler: async () => { ... } });

     - a run never overlaps the previous one of the same job (it is skipped and logged);
     - each run is logged with its duration (logs table, type JOB); an error never stops the scheduler;
     - in a PM2 cluster only the first process (NODE_APP_INSTANCE 0) runs the jobs, unless the job
       says everyInstance: true;
     - between machines: each run of a job that is not everyInstance takes a lock in the database (GET_LOCK, see JobLock.ts);
       when another machine holds it, the run is skipped (logged in debug), and the lock is always released;
     - JOBS.ENABLED=false turns every job off; JOBS.TIMEZONE is the time zone of the expressions;
     - stopJobs() is called by the graceful shutdown and waits for the runs in course;
     - a job whose cron is a FUNCTION (its pace is a setting, e.g. cronEveryMinutes(config...)) is rescheduled when the
       configuration is reloaded (event config.changed): the new pace applies without a restart.
*/

export interface JobDefinition {
    /** Unique name (for the logs) */
    name: string;
    /** Cron expression: "*\/5 * * * *" (minutes) or with seconds "0 *\/5 * * * *" A function is read again at every configuration reload. */
    cron: string | (() => string);
    handler: () => Promise<unknown> | unknown;
    /** Run once right after startJobs() too. Default false */
    runOnStart?: boolean;
    /** false = registered but never scheduled. Default true */
    enabled?: boolean;
    /** Run in every process of a cluster (default false: only in the first one) */
    everyInstance?: boolean;
}

interface RegisteredJob {
    definition: JobDefinition;
    task: { start(): unknown; stop(): unknown; destroy(): unknown } | null;
    /** The expression the task was scheduled with */
    scheduledCron: string | null;
    running: Promise<void> | null;
}

const jobs = new Map<string, RegisteredJob>();
let started = false;

/** Whether this process is the one that runs the jobs of a cluster (always true outside PM2). */
export function isPrimaryInstance(env: NodeJS.ProcessEnv = process.env): boolean {
    const instance = env.NODE_APP_INSTANCE ?? env.pm_id_instance;
    return instance === undefined || instance === "" || instance === "0";
}

/** The cron expression of a job now (a function is called). */
function cronOf(definition: JobDefinition): string {
    return typeof definition.cron === "function" ? definition.cron() : definition.cron;
}

/** Registers a job. When the scheduler is already running, the job starts at once. */
export function registerJob(definition: JobDefinition): void {
    if (!definition?.name || typeof definition.handler !== "function") {
        throw new Error("A job needs a name and a handler");
    }
    const expression = cronOf(definition);
    if (!cron.validate(expression)) {
        throw new Error(`Job ${definition.name}: invalid cron expression "${expression}"`);
    }
    if (jobs.has(definition.name)) {
        throw new Error(`Job ${definition.name} is already registered`);
    }
    const job: RegisteredJob = { definition, task: null, scheduledCron: null, running: null };
    jobs.set(definition.name, job);
    if (started) {
        schedule(job);
    }
}

/** Runs a job now (also used by the schedule). A run in course is not started twice. */
export async function runJob(name: string): Promise<"done" | "failed" | "skipped"> {
    const job = jobs.get(name);
    if (!job) {
        throw new Error(`Unknown job ${name}`);
    }
    if (job.running) {
        await insertLogBackend("runJob", "JobScheduler", `Job ${name} skipped: the previous run is still running`,
            200, ConstLogs.JOB, null, null).catch(() => undefined);
        return "skipped";
    }

    // Kept while it runs: a second run of the same job is skipped (above) and stopJobs() waits for it
    const execution = runWithLock(job);
    job.running = execution.then(() => undefined);
    try {
        return await execution;
    } finally {
        job.running = null;
    }
}

/** Where the lock of a run is taken: the connection of the process (tests point it to another one). */
function processDataSource(): DataSource | null {
    // Loaded when needed: the connection reaches the module registry, which reaches this file
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require("tenshi/persistance/TypeORMConnection").Database.current();
}
let lockSource: () => DataSource | null = processDataSource;

/** Tests only: the data source the locks are taken on (null = the connection of the process). */
export function setJobLockSourceForTests(source: (() => DataSource | null) | null): void {
    lockSource = source ?? processDataSource;
}

/**
 * A run of a job that is not everyInstance holds the lock of its name while it runs (JobLock.ts): when another machine has it the run
 * is skipped. The lock is released always, also when the job fails. Never throws.
 */
async function runWithLock(job: RegisteredJob): Promise<"done" | "failed" | "skipped"> {
    const name = job.definition.name;
    if (job.definition.everyInstance) {
        return executeJob(job);
    }
    let lock: Awaited<ReturnType<typeof acquireJobLock>>;
    try {
        lock = await acquireJobLock(lockSource(), name);
    } catch (error: any) {
        const reason = maskSecretsForLog(String(error?.message ?? error));
        await insertLogBackend("runJob", "JobScheduler", `Job ${name} not run: its lock could not be taken: ${reason}`,
            500, ConstStatusJson.ERROR, null, null).catch(() => undefined);
        return "failed";
    }
    if (lock === "busy") {
        debuggingMessage(`Job ${name} skipped: another machine is running it (lock tenshi_job_${name})`);
        return "skipped";
    }
    try {
        return await executeJob(job);
    } finally {
        if (lock !== "none") {
            await lock.release().catch(() => undefined);
        }
    }
}

/** Runs the handler once and logs the result with its duration. Never throws. */
async function executeJob(job: RegisteredJob): Promise<"done" | "failed"> {
    const name = job.definition.name;
    const begin = Date.now();
    try {
        await job.definition.handler();
    } catch (error: any) {
        const reason = maskSecretsForLog(String(error?.message ?? error));
        await insertLogBackend("runJob", "JobScheduler", `Job ${name} failed after ${Date.now() - begin} ms: ${reason}`,
            500, ConstStatusJson.ERROR, null, null).catch(() => undefined);
        return "failed";
    }
    await insertLogBackend("runJob", "JobScheduler", `Job ${name} done in ${Date.now() - begin} ms`,
        200, ConstLogs.JOB, null, null).catch(() => undefined);
    return "done";
}

function schedule(job: RegisteredJob): void {
    const config = ConfigManager.getInstance().getConfig();
    const { definition } = job;
    if (definition.enabled === false || (!definition.everyInstance && !isPrimaryInstance())) {
        return;
    }
    const expression = cronOf(definition);
    if (!cron.validate(expression)) return;
    job.scheduledCron = expression;
    job.task = cron.schedule(expression, () => { void runJob(definition.name); },
                             { name: definition.name, timezone: config.JOBS?.TIMEZONE || undefined });
    if (definition.runOnStart) {
        void runJob(definition.name);
    }
}

/**
 * The jobs whose cron is a function take the new pace of the configuration (a reload): the task is replaced when the
 * expression changed. A run in course is not interrupted. Answers the names of the jobs that changed.
 */
export function rescheduleJobs(): string[] {
    const changed: string[] = [];
    for (const job of jobs.values()) {
        if (!started || typeof job.definition.cron !== "function" || job.task === null) continue;
        const expression = cronOf(job.definition);
        if (expression === job.scheduledCron || !cron.validate(expression)) continue;
        job.task.stop();
        job.task.destroy();
        job.task = null;
        const wasRunOnStart = job.definition.runOnStart;
        job.definition.runOnStart = false;
        schedule(job);
        job.definition.runOnStart = wasRunOnStart;
        changed.push(job.definition.name);
    }
    return changed;
}

let listening = false;

/** Starts the registered jobs (JOBS.ENABLED). Called by TenshiMain after the app listens. */
export function startJobs(): number {
    const config = ConfigManager.getInstance().getConfig();
    if (started || config.JOBS?.ENABLED === false) {
        return 0;
    }
    started = true;
    jobs.forEach(schedule);
    if (!listening) {
        listening = true;
        eventBus.on("config.changed", () => { rescheduleJobs(); }, { name: "jobs:reschedule" });
    }
    return [...jobs.values()].filter(job => job.task !== null).length;
}

/** Whether a run of some job is in course. */
export function jobsRunning(): boolean {
    return [...jobs.values()].some(job => job.running !== null);
}

/** Stops scheduling and waits up to [waitMs] for the runs in course. */
export async function stopJobs(waitMs: number = 10_000): Promise<void> {
    started = false;
    for (const job of jobs.values()) {
        if (job.task) {
            await job.task.stop();
            await job.task.destroy();
            job.task = null;
        }
    }
    const running = [...jobs.values()].map(job => job.running).filter((run): run is Promise<void> => run !== null);
    if (running.length > 0) {
        await Promise.race([Promise.allSettled(running), new Promise(resolve => setTimeout(resolve, waitMs).unref?.())]);
    }
}

/** Names of the registered jobs and whether each one is scheduled in this process. */
export function listJobs(): Array<{ name: string; cron: string; scheduled: boolean }> {
    return [...jobs.values()].map(job => ({ name: job.definition.name, cron: job.scheduledCron ?? cronOf(job.definition), scheduled: job.task !== null }));
}

/** Tests only: stop and forget every job. */
export async function resetJobsForTests(): Promise<void> {
    await stopJobs(0);
    jobs.clear();
    lockSource = processDataSource;
}
