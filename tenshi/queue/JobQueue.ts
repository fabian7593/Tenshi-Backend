import { EntityManager } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { Job } from "tenshi/entity/Job";
import { JobRepository } from "tenshi/queue/JobRepository";

/*
    The durable job queue: work that must not be lost when a process stops (emails, webhooks, the
    events of the payment providers...). Jobs live in the table "jobs" of the same database, so every
    process of a cluster shares them and a job survives a restart.

        // Once, at start (every process registers the same handlers)
        jobQueue.register("email.send", async (payload, job) => { await transporter.send(payload); });

        // Anywhere
        await jobQueue.enqueue("email.send", { to, subject, html });
        // Inside a transaction: the job exists only if the transaction commits
        await withTransaction(async (manager) => { ...; await jobQueue.enqueue("x", data, { manager }); });

    A handler that throws is retried with exponential backoff (QUEUE.BACKOFF_*), up to max attempts;
    then the job is "dead" and an admin can retry it (POST /jobs/:id/retry). Throw PermanentJobError
    to skip the retries. A job may run more than once (a worker that dies in the middle loses its lease
    and another worker runs the job again), so handlers must be idempotent: doing the work twice must
    be harmless (check whether it is already done, use idempotency keys with providers).

    The worker that runs the jobs is tenshi/queue/JobWorker.ts (one per process, started by TenshiMain).
*/

/** What a handler knows about the job it runs. */
export interface JobContext {
    jobId: number;
    type: string;
    queue: string;
    /** 1 for the first attempt */
    attempt: number;
    maxAttempts: number;
    /** true when a failure now makes the job dead */
    isLastAttempt: boolean;
}

export type JobHandler<Payload = any> = (payload: Payload, context: JobContext) => unknown | Promise<unknown>;

/** Defaults of the jobs of one type. */
export interface JobTypeOptions {
    /** Attempts before "dead" (default QUEUE.MAX_ATTEMPTS) */
    maxAttempts?: number;
    /** The queue name shown in the listings (default "default") */
    queue?: string;
    /**
     * The jobs of this type are taken only while this returns true (the module that registered
     * them is on). While it is false they wait in the table, nothing is lost. Default: always.
     */
    isActive?: () => boolean;
}

export interface EnqueueOptions extends JobTypeOptions {
    /** Not before this moment */
    runAt?: Date;
    /** Not before this many milliseconds from now */
    delayMs?: number;
    /** The same key twice gives the same job (it is created once) */
    idempotencyKey?: string | null;
    /** The manager of a transaction in course: the job is written inside it */
    manager?: EntityManager | null;
    /**
     * A task a person started (an import, an export, a report): it shows in their My tasks, and only in the company it
     * was started in. Leave it out for the work of the system (emails, webhooks): nobody sees those but the super admin.
     */
    startedBy?: { userId: string; organizationId: string | null } | null;
    /** What the task is about, in words for that person ("customers.csv"); 200 characters at most */
    title?: string | null;
}

/** The answer of enqueue(): the job, and whether it is new (false = the idempotency key existed). */
export interface EnqueuedJob {
    id: number;
    created: boolean;
    job: Job;
}

interface RegisteredHandler {
    handler: JobHandler;
    options: JobTypeOptions;
}

export class JobQueue {
    private readonly handlers = new Map<string, RegisteredHandler>();

    constructor(private readonly repositoryFactory: () => JobRepository = () => new JobRepository()) {}

    /** Registers (or replaces) the handler of [type]. Safe to call again with the same type. */
    register<Payload = any>(type: string, handler: JobHandler<Payload>, options: JobTypeOptions = {}): void {
        if (typeof type !== "string" || type.trim() === "" || type.length > 100) {
            throw new Error("A job type needs a name of 1 to 100 characters");
        }
        if (typeof handler !== "function") {
            throw new Error(`The handler of the job type "${type}" must be a function`);
        }
        this.handlers.set(type, { handler, options });
    }

    unregister(type: string): void {
        this.handlers.delete(type);
    }

    /** The types this process can run now (the worker only takes these; a module that is off is left out). */
    registeredTypes(): string[] {
        return [...this.handlers.entries()]
            .filter(([, registered]) => {
                try {
                    return registered.options.isActive === undefined || registered.options.isActive() === true;
                } catch {
                    return false;
                }
            })
            .map(([type]) => type);
    }

    handlerOf(type: string): RegisteredHandler | null {
        return this.handlers.get(type) ?? null;
    }

    /** Adds a job. The payload must be JSON (ids and small facts; never passwords or tokens). */
    async enqueue<Payload = any>(type: string, payload: Payload, options: EnqueueOptions = {}): Promise<EnqueuedJob> {
        const config = ConfigManager.getInstance().getConfig();
        const defaults = this.handlers.get(type)?.options ?? {};
        const maxAttempts = Math.max(1, Math.floor(Number(options.maxAttempts ?? defaults.maxAttempts ?? config.QUEUE.MAX_ATTEMPTS) || 1));
        const runAt = options.runAt ?? new Date(Date.now() + Math.max(0, Number(options.delayMs ?? 0)));
        const key = options.idempotencyKey ? String(options.idempotencyKey).slice(0, 150) : null;

        const base = this.repositoryFactory();
        const repository = options.manager ? base.withManager(options.manager) : base;
        const { job, created } = await repository.insert({
            queue: String(options.queue ?? defaults.queue ?? "default").slice(0, 50),
            type,
            payload,
            maxAttempts,
            runAt,
            idempotencyKey: key,
            userId: options.startedBy?.userId ? String(options.startedBy.userId).slice(0, 100) : null,
            organizationId: options.startedBy?.organizationId ? String(options.startedBy.organizationId).slice(0, 36) : null,
            title: options.title ? String(options.title).slice(0, 200) : null,
        });
        return { id: job.id, created, job };
    }

    /** Tests only: forget every handler. */
    clear(): void {
        this.handlers.clear();
    }
}

/** The queue of the application. */
export const jobQueue = new JobQueue();
