import os from "os";
import { randomBytes } from "crypto";
import ConfigManager, { QueueConfig } from "tenshi/config/ConfigManager";
import { Job } from "tenshi/entity/Job";
import { JobQueue, JobContext, jobQueue } from "tenshi/queue/JobQueue";
import { JobRepository, errorText } from "tenshi/queue/JobRepository";
import { PermanentJobError } from "tenshi/queue/JobErrors";
import { backoffDelayMs } from "tenshi/queue/Backoff";
import { insertLogBackend } from "tenshi/utils/logsUtils";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { settledOutcomeOf } from "tenshi/queue/TaskKinds";

/*
    The worker of one process: it takes jobs from the table and runs their handlers.

      - It polls every QUEUE.POLL_INTERVAL_MS (sooner when there is more work) and runs up to
        QUEUE.CONCURRENCY jobs at the same time. Every QUEUE.* key is read on each round: a change of
        the configuration applies without a restart (MODULES.queue=false makes it idle).
      - It only takes the types this process registered (jobQueue.register).
      - A taken job is leased for QUEUE.LEASE_SECONDS; while the handler runs the lease is extended
        every half lease. If the process dies, the lease ends and another worker takes the job again.
      - A failure is retried later (exponential backoff with jitter); after the last attempt, or with
        PermanentJobError, the job is "dead" and the reason goes to the logs table.
      - stop() takes no new jobs and waits for the ones in course (up to a timeout). A job still running
        at the timeout keeps its lease and is taken again after it ends (it is never lost).
*/

export interface JobWorkerOptions {
    queue?: JobQueue;
    repository?: JobRepository;
    /** A name for the locks ("host:pid:random" by default) */
    workerId?: string;
    /** The settings (QUEUE of the configuration by default; tests pass their own) */
    settings?: () => QueueConfig;
}

export class JobWorker {
    private readonly queue: JobQueue;
    private readonly repository: JobRepository;
    private readonly settings: () => QueueConfig;
    readonly workerId: string;

    private running = false;
    private timer: NodeJS.Timeout | null = null;
    private ticking = false;
    private readonly inFlight = new Set<Promise<void>>();

    constructor(options: JobWorkerOptions = {}) {
        this.queue = options.queue ?? jobQueue;
        this.repository = options.repository ?? new JobRepository();
        this.settings = options.settings ?? (() => ConfigManager.getInstance().getConfig().QUEUE);
        this.workerId = options.workerId ?? `${os.hostname()}:${process.pid}:${randomBytes(3).toString("hex")}`.slice(0, 100);
    }

    isRunning(): boolean {
        return this.running;
    }

    /** Jobs this worker is running now. */
    inFlightCount(): number {
        return this.inFlight.size;
    }

    /** Starts polling (does nothing when it already runs). */
    start(): void {
        if (this.running) return;
        this.running = true;
        this.schedule(0);
    }

    /**
     * Stops taking jobs and waits up to [timeoutMs] for the ones in course. Resolves true when all of
     * them ended in time.
     */
    async stop(timeoutMs: number = 10_000): Promise<boolean> {
        this.running = false;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        return this.waitForInFlight(timeoutMs);
    }

    /**
     * Takes one batch of ready jobs and waits until they end. Answers how many ran. For tests and
     * scripts; the polling loop of start() does the same continuously.
     */
    async runOnce(): Promise<number> {
        const jobs = await this.claimBatch(Math.max(1, this.settings().CONCURRENCY));
        await Promise.all(jobs.map(job => this.track(job)));
        return jobs.length;
    }

    /** Runs batches until no job is ready (or [maxMs] passed). Answers how many ran. */
    async runUntilIdle(maxMs: number = 15_000): Promise<number> {
        const deadline = Date.now() + maxMs;
        let total = 0;
        while (Date.now() < deadline) {
            const ran = await this.runOnce();
            if (ran === 0) break;
            total += ran;
        }
        return total;
    }

    private schedule(delayMs: number): void {
        if (!this.running) return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => { void this.tick(); }, Math.max(0, delayMs));
        this.timer.unref?.();
    }

    /** One round of the loop: take what fits, then wait for the next round. */
    private async tick(): Promise<void> {
        if (!this.running || this.ticking) return;
        this.ticking = true;
        const settings = this.settings();
        let nextDelay = settings.POLL_INTERVAL_MS;
        try {
            const free = settings.CONCURRENCY - this.inFlight.size;
            if (isModuleActive("queue") && free > 0) {
                const jobs = await this.claimBatch(free);
                jobs.forEach(job => { void this.track(job); });
                // A full batch: there may be more work waiting
                if (jobs.length === free) nextDelay = 0;
            }
        } catch (error) {
            // The database may be down for a moment: try again at the next round, never crash the process
            await this.log(`The queue worker could not take jobs: ${errorText(error)}`);
        } finally {
            this.ticking = false;
            this.schedule(nextDelay);
        }
    }

    private async claimBatch(limit: number): Promise<Job[]> {
        const types = this.queue.registeredTypes();
        return this.repository.claim(this.workerId, types, limit, this.settings().LEASE_SECONDS);
    }

    /** Runs [job] and keeps its promise while it runs (stop() waits for it). */
    private track(job: Job): Promise<void> {
        const run = this.execute(job).finally(() => {
            this.inFlight.delete(run);
            // A slot is free: look for more work soon
            if (this.running) this.schedule(0);
        });
        this.inFlight.add(run);
        return run;
    }

    private async execute(job: Job): Promise<void> {
        const settings = this.settings();
        const leaseMs = settings.LEASE_SECONDS * 1000;
        const heartbeat = setInterval(() => {
            void this.repository.extendLease(job.id, this.workerId, new Date(Date.now() + leaseMs)).catch(() => undefined);
        }, Math.max(1000, Math.floor(leaseMs / 2)));
        heartbeat.unref?.();

        const attempt = Number(job.attempts);
        const maxAttempts = Number(job.max_attempts);
        const context: JobContext = {
            jobId: job.id, type: job.type, queue: job.queue, attempt, maxAttempts, isLastAttempt: attempt >= maxAttempts,
        };

        try {
            const registered = this.queue.handlerOf(job.type);
            if (!registered) {
                throw new Error(`No handler is registered for the job type "${job.type}" in this process (jobQueue.register)`);
            }
            await registered.handler(JSON.parse(job.payload), context);
            const completed = await this.repository.complete(job.id, this.workerId);
            // Phase 4: an import that failed as a whole ended well for the queue; the person must read "failed"
            if (completed) await this.settleOutcome(job);
        } catch (error) {
            const permanent = error instanceof PermanentJobError;
            const retryAt = !permanent && attempt < maxAttempts
                ? new Date(Date.now() + backoffDelayMs(attempt, settings.BACKOFF_BASE_MS, settings.BACKOFF_MAX_MS))
                : null;
            const message = errorText(error);
            await this.repository.fail(job.id, this.workerId, message, retryAt).catch(() => false);
            if (retryAt === null) {
                await this.log(`Job ${job.id} (${job.type}) is dead after ${attempt} attempt(s): ${message}. ` +
                    `Fix the cause and retry it with POST /jobs/${job.id}/retry`);
            }
        } finally {
            clearInterval(heartbeat);
        }
    }

    /** Keeps "failed" in jobs.outcome when the work of [job] failed as a whole (never fails the job: it already ended). */
    private async settleOutcome(job: Job): Promise<void> {
        try {
            const outcome = await settledOutcomeOf(job);
            if (outcome !== null) await this.repository.setOutcome(job.id, outcome);
        } catch {
            // The task still shows its state from its outcome when it is read
        }
    }

    private async waitForInFlight(timeoutMs: number): Promise<boolean> {
        if (this.inFlight.size === 0) return true;
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs)); timer.unref?.(); });
        const done = Promise.allSettled([...this.inFlight]).then(() => true);
        const result = await Promise.race([done, timeout]);
        if (timer) clearTimeout(timer);
        return result;
    }

    private async log(message: string): Promise<void> {
        await insertLogBackend("worker", "JobQueue", message, 500, "ERROR", null, null).catch(() => undefined);
    }
}

//*************************************** */
//   The worker of this process
//*************************************** */

let processWorker: JobWorker | null = null;

/** The worker of this process (created on first use). */
export function getQueueWorker(): JobWorker {
    if (processWorker === null) processWorker = new JobWorker();
    return processWorker;
}

/** Starts the worker of this process (TenshiMain calls it after the app listens). */
export function startQueueWorker(): JobWorker {
    const worker = getQueueWorker();
    worker.start();
    return worker;
}

/** Stops the worker of this process, waiting up to [timeoutMs] for the jobs in course (graceful shutdown). */
export async function stopQueueWorker(timeoutMs: number = 10_000): Promise<boolean> {
    if (processWorker === null) return true;
    return processWorker.stop(timeoutMs);
}
