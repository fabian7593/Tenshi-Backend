import cron from "node-cron";
import ConfigManager from "tenshi/config/ConfigManager";
import { insertLogBackend } from "tenshi/utils/logsUtils";
import { ConstLogs, ConstStatusJson } from "tenshi/consts/Const";
import { maskSecretsForLog } from "tenshi/utils/httpUtils";

/*
    Scheduled jobs (node-cron), generic: the application registers its own jobs.

        registerJob({ name: "purge-carts", cron: "0 3 * * *", handler: async () => { ... } });

     - a run never overlaps the previous one of the same job (it is skipped and logged);
     - each run is logged with its duration (logs table, type JOB); an error never stops the scheduler;
     - in a PM2 cluster only the first process (NODE_APP_INSTANCE 0) runs the jobs, unless the job
       says everyInstance: true;
     - JOBS.ENABLED=false turns every job off; JOBS.TIMEZONE is the time zone of the expressions;
     - stopJobs() is called by the graceful shutdown and waits for the runs in course.
*/

export interface JobDefinition {
    /** Unique name (for the logs) */
    name: string;
    /** Cron expression: "*\/5 * * * *" (minutes) or with seconds "0 *\/5 * * * *" */
    cron: string;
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
    running: Promise<void> | null;
}

const jobs = new Map<string, RegisteredJob>();
let started = false;

/** Whether this process is the one that runs the jobs of a cluster (always true outside PM2). */
export function isPrimaryInstance(env: NodeJS.ProcessEnv = process.env): boolean {
    const instance = env.NODE_APP_INSTANCE ?? env.pm_id_instance;
    return instance === undefined || instance === "" || instance === "0";
}

/** Registers a job. When the scheduler is already running, the job starts at once. */
export function registerJob(definition: JobDefinition): void {
    if (!definition?.name || typeof definition.handler !== "function") {
        throw new Error("A job needs a name and a handler");
    }
    if (!cron.validate(definition.cron)) {
        throw new Error(`Job ${definition.name}: invalid cron expression "${definition.cron}"`);
    }
    if (jobs.has(definition.name)) {
        throw new Error(`Job ${definition.name} is already registered`);
    }
    const job: RegisteredJob = { definition, task: null, running: null };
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
    const execution = executeJob(job);
    job.running = execution.then(() => undefined);
    try {
        return await execution;
    } finally {
        job.running = null;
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
    job.task = cron.schedule(definition.cron, () => { void runJob(definition.name); },
                             { name: definition.name, timezone: config.JOBS?.TIMEZONE || undefined });
    if (definition.runOnStart) {
        void runJob(definition.name);
    }
}

/** Starts the registered jobs (JOBS.ENABLED). Called by TenshiMain after the app listens. */
export function startJobs(): number {
    const config = ConfigManager.getInstance().getConfig();
    if (started || config.JOBS?.ENABLED === false) {
        return 0;
    }
    started = true;
    jobs.forEach(schedule);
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
    return [...jobs.values()].map(job => ({ name: job.definition.name, cron: job.definition.cron, scheduled: job.task !== null }));
}

/** Tests only: stop and forget every job. */
export async function resetJobsForTests(): Promise<void> {
    await stopJobs(0);
    jobs.clear();
}
