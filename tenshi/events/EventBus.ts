import { TenshiEventMap } from "tenshi/events/TenshiEvents";
import { runAfterCommit } from "tenshi/persistance/TransactionScope";

/*
    A typed event bus that lives inside ONE process ("in-process").

        eventBus.on("user.registered", async (event) => { ... });            // sync (default)
        eventBus.on("user.registered", sendWelcome, { mode: "async" });       // in the background
        await eventBus.publish("user.registered", { userId, email, method: "password", context });

    Two kinds of subscribers:
     - "sync"  (default): publish() waits for them, one after the other, in the order they subscribed.
                Use it for short work that must be done before the answer (an audit row).
     - "async": they run after publish() returns (next turn of the event loop); nobody waits for them.
                Use it for slow work the client should not wait for (emails, notifications).

    A subscriber that throws never breaks the request that published the event: the error is written
    to the log (logs table, type ERROR) and the other subscribers still run.

    IMPORTANT, "sync" and "async" delivery is per process and in memory: if the process stops (deploy,
    crash) while an async subscriber is pending, that work is lost, and other processes of a cluster do
    not see the event. For work that must not be lost use onDurable(): the event becomes a job of the
    durable queue (table jobs, tenshi/queue), with retries, run by a worker of any process.

    Publish after the data is saved (after the transaction commits): a subscriber must never see a
    change that is later rolled back. Inside withTransaction (or a route built with .transactional())
    publish() does that by itself: the event waits for the commit and is dropped on a rollback.

    A subscriber with isActive (the modules of tenshi/modules use it) only runs while isActive()
    returns true: a module that is turned off stops hearing events without being unsubscribed.
*/

export type SubscriberMode = "sync" | "async";

export type EventHandler<Payload> = (payload: Payload) => unknown | Promise<unknown>;

export interface SubscribeOptions {
    /** "sync" (default) = publish() waits for it; "async" = runs in the background */
    mode?: SubscriberMode;
    /**
     * A name for the logs. Subscribing again with the same name (for the same event) replaces the
     * old subscriber, so registering twice (two createApp() in one process) never runs it twice.
     */
    name?: string;
    /** Runs only while this returns true (the module of the subscriber is on). Default: always */
    isActive?: () => boolean;
}

/** Options of a durable subscriber (onDurable). */
export interface DurableSubscribeOptions {
    /** Required and stable: the queued jobs are of type "event:<name>" */
    name: string;
    /** Attempts before the job is dead (default QUEUE.MAX_ATTEMPTS) */
    maxAttempts?: number;
    /** Only while this returns true: the event is not queued and its jobs are not taken (module off) */
    isActive?: () => boolean;
    /** Another queue (tests); default the queue of the application */
    queue?: { register: (type: string, handler: (payload: any) => unknown, options?: any) => void; enqueue: (type: string, payload: any) => Promise<unknown> };
}

/** Where the errors of the subscribers go (the default writes them to the log). */
export type SubscriberErrorReporter = (eventName: string, subscriberName: string, error: unknown) => void | Promise<void>;

interface Subscriber {
    name: string;
    mode: SubscriberMode;
    handler: EventHandler<any>;
    isActive: (() => boolean) | null;
}

let anonymousCounter = 0;

export class EventBus<Events extends object> {
    private readonly subscribers = new Map<keyof Events, Subscriber[]>();
    private readonly pending = new Set<Promise<void>>();

    constructor(private readonly reportError: SubscriberErrorReporter = defaultErrorReporter) {}

    /**
     * Subscribes [handler] to [event]. Returns a function that unsubscribes it.
     */
    on<K extends keyof Events>(event: K, handler: EventHandler<Events[K]>, options: SubscribeOptions = {}): () => void {
        if (typeof handler !== "function") {
            throw new Error(`The subscriber of "${String(event)}" must be a function`);
        }
        const name = options.name ?? `subscriber-${++anonymousCounter}`;
        const mode: SubscriberMode = options.mode === "async" ? "async" : "sync";
        const list = (this.subscribers.get(event) ?? []).filter(existing => existing.name !== name);
        list.push({ name, mode, handler, isActive: typeof options.isActive === "function" ? options.isActive : null });
        this.subscribers.set(event, list);
        return () => this.off(event, name);
    }

    /**
     * A DURABLE subscriber: the event is written to the job queue (table jobs) when it is published,
     * and [handler] runs later in a worker of any process, with retries and backoff. It survives a
     * restart and a failure of the handler (it is retried; after the last attempt the job is "dead"
     * and an admin can retry it). Use it for work that must happen (sync with a CRM, a ledger entry):
     *
     *     eventBus.onDurable("user.registered", async (event) => crm.addContact(event.userId), { name: "crm:add-contact" });
     *
     * - [options.name] is required and stable: it is the job type ("event:<name>") of the queued work,
     *   so every process must register the same name (jobs of an unknown type are never taken).
     * - The payload travels as JSON (ids and small facts, as every event payload).
     * - The handler may run more than once (a worker that dies in the middle): make it idempotent.
     */
    onDurable<K extends keyof Events>(event: K, handler: EventHandler<Events[K]>, options: DurableSubscribeOptions): () => void {
        if (typeof handler !== "function") {
            throw new Error(`The durable subscriber of "${String(event)}" must be a function`);
        }
        if (!options || typeof options.name !== "string" || options.name.trim() === "") {
            throw new Error(`A durable subscriber of "${String(event)}" needs a name (it is the type of its jobs)`);
        }
        // Loaded lazily: the queue reaches the database layer, which must not load while this module loads
        const queue = options.queue ?? require("tenshi/queue/JobQueue").jobQueue;
        const jobType = `event:${options.name}`;
        queue.register(jobType, async (job: { event: string; payload: Events[K] }) => handler(job.payload),
            { maxAttempts: options.maxAttempts, queue: "events", isActive: options.isActive });
        // A sync subscriber: publish() returns once the job is written
        return this.on(event, async (payload) => {
            await queue.enqueue(jobType, { event: String(event), payload });
        }, { name: `durable:${options.name}`, isActive: options.isActive });
    }

    /** Removes the subscriber called [name] from [event]. */
    off<K extends keyof Events>(event: K, name: string): void {
        const list = (this.subscribers.get(event) ?? []).filter(existing => existing.name !== name);
        if (list.length > 0) {
            this.subscribers.set(event, list);
        } else {
            this.subscribers.delete(event);
        }
    }

    /** How many subscribers [event] has. */
    listenerCount<K extends keyof Events>(event: K): number {
        return this.subscribers.get(event)?.length ?? 0;
    }

    /**
     * Tells the subscribers of [event] that it happened. Waits for the "sync" ones, schedules the
     * "async" ones. Never throws because of a subscriber.
     *
     * Inside a transaction in course the event waits for the commit (and is dropped on a rollback):
     * then this returns at once, and the subscribers run right after the commit.
     */
    async publish<K extends keyof Events>(event: K, payload: Events[K]): Promise<void> {
        if (runAfterCommit(() => this.publishNow(event, payload))) {
            return;
        }
        await this.publishNow(event, payload);
    }

    /** publish() without waiting for a transaction. */
    private async publishNow<K extends keyof Events>(event: K, payload: Events[K]): Promise<void> {
        // A copy: a subscriber that subscribes or unsubscribes while we run does not change this
        // round. A subscriber of a module that is off is skipped
        const list = [...(this.subscribers.get(event) ?? [])].filter(subscriber => isActive(subscriber));

        for (const subscriber of list.filter(s => s.mode === "sync")) {
            await this.runSafely(String(event), subscriber, payload);
        }

        // Scheduled after the sync ones: they start once publish() has returned
        for (const subscriber of list.filter(s => s.mode === "async")) {
            this.runInBackground(String(event), subscriber, payload);
        }
    }

    /**
     * Waits until the "async" subscribers already scheduled have finished (tests, graceful shutdown).
     * [timeoutMs] = the most it waits.
     */
    async drain(timeoutMs: number = 10_000): Promise<void> {
        const deadline = Date.now() + timeoutMs;
        // New background work may be scheduled by the work we wait for: loop until nothing is left
        while (this.pending.size > 0 && Date.now() < deadline) {
            const left = Math.max(1, deadline - Date.now());
            let timer: NodeJS.Timeout | undefined;
            const timeout = new Promise<void>(resolve => { timer = setTimeout(resolve, left); timer.unref?.(); });
            await Promise.race([Promise.allSettled([...this.pending]), timeout]);
            if (timer) clearTimeout(timer);
        }
    }

    /** Forgets every subscriber (tests). */
    clear(): void {
        this.subscribers.clear();
    }

    private runInBackground(eventName: string, subscriber: Subscriber, payload: unknown): void {
        const run = new Promise<void>(resolve => setImmediate(resolve))
            .then(() => this.runSafely(eventName, subscriber, payload));
        this.pending.add(run);
        void run.finally(() => this.pending.delete(run));
    }

    private async runSafely(eventName: string, subscriber: Subscriber, payload: unknown): Promise<void> {
        try {
            await subscriber.handler(payload);
        } catch (error) {
            try {
                await this.reportError(eventName, subscriber.name, error);
            } catch {
                // The reporter itself failed: nothing else can be done without breaking the request
            }
        }
    }
}

/** Whether a subscriber runs now (no isActive = always; an isActive that throws = no). */
function isActive(subscriber: Subscriber): boolean {
    if (subscriber.isActive === null) return true;
    try {
        return subscriber.isActive() === true;
    } catch {
        return false;
    }
}

/** Writes the error of a subscriber to the log (loaded lazily: the log needs the database). */
async function defaultErrorReporter(eventName: string, subscriberName: string, error: unknown): Promise<void> {
    const { insertLogBackend, debuggingMessage } = require("tenshi/utils/logsUtils");
    const { maskSecretsForLog } = require("tenshi/utils/httpUtils");
    const text = maskSecretsForLog(String((error as any)?.message ?? error));
    debuggingMessage(`Subscriber "${subscriberName}" of event "${eventName}" failed: ${text}`);
    await insertLogBackend("publish", "EventBus", `Subscriber "${subscriberName}" of event "${eventName}" failed: ${text}`,
        500, "ERROR", null, null);
}

/**
 * The bus of the application. Every module publishes and subscribes here.
 * Its type knows every event of TenshiEventMap (and the ones the application adds to it).
 */
export const eventBus = new EventBus<TenshiEventMap>();
