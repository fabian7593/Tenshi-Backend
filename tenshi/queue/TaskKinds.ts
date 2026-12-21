import { Job, JobStatus } from "tenshi/entity/Job";

/*
    The jobs a person started, in words (My tasks and the Background tasks of the super admin).

    The queue has six statuses; a person reads five states:

        waiting    pending, or failed and waiting to try again (retrying: true)
        working    running
        done       succeeded
        failed     dead: every attempt failed
        canceled   canceled before it ran

    A module says what its jobs are with registerTaskKind(type, { kind, outcome }): the kind ("import", "export",
    "report") and, optionally, what the work really gave. An import is the example: its job ends well even when the file
    had no column "email", so its outcome reads the import and says "failed" with that reason, and how many rows went in.

        registerTaskKind("tenshi:csv-import", {
            kind: "import",
            outcome: async (job, payload) => ({ state: "done", result: { added: 120, failed: 3 }, link: { kind: "import", id: 12 } }),
        });

    When the worker ends a job well, it asks its outcome once (settledOutcomeOf): "failed" is kept in jobs.outcome, so the
    filter "failed" finds the import that failed as a whole.

    A job of an unknown type is the kind "task" with the state of the queue.
*/

export type TaskState = "waiting" | "working" | "done" | "failed" | "canceled";

export const TASK_STATES: ReadonlyArray<TaskState> = ["waiting", "working", "done", "failed", "canceled"];

/** The statuses of the queue behind each state in words. */
export const STATUSES_OF: Readonly<Record<TaskState, JobStatus[]>> = {
    waiting: ["pending", "failed"],
    working: ["running"],
    done: ["succeeded"],
    failed: ["dead"],
    canceled: ["canceled"],
};

/** The state in words of a status of the queue. */
export function taskStateOf(status: JobStatus | string): TaskState {
    for (const state of TASK_STATES) {
        if ((STATUSES_OF[state] as string[]).includes(status)) return state;
    }
    return "waiting";
}

/** What the work of a task really gave (every field is optional: what is left out comes from the queue). */
export interface TaskOutcome {
    /** The state in words, when the work says more than the queue (an import that failed as a whole) */
    state?: TaskState;
    /** What happened, in words a person can act on ("The file has no column email"); never a stack trace */
    reason?: string | null;
    /** Small counts ({ added: 120, failed: 3 }) */
    result?: Record<string, number> | null;
    /** What the task made or read: { kind: "import", id: 12 } */
    link?: { kind: string; id: number | string } | null;
}

export interface TaskKind {
    /** "import", "export", "report", "summary"... (the web says it in words) */
    kind: string;
    /** Reads what the work gave. Runs inside the request of the person who asks (keep it to ids of the payload). */
    outcome?: (job: Job, payload: any) => Promise<TaskOutcome | null>;
}

/** A task as a person reads it. */
export interface TaskView {
    id: number;
    kind: string;
    title: string | null;
    state: TaskState;
    /** It failed and will try again by itself (state "waiting") */
    retrying: boolean;
    reason: string | null;
    result: Record<string, number> | null;
    link: { kind: string; id: number | string } | null;
    created_date: string | null;
    finished_at: string | null;
}

const kinds = new Map<string, TaskKind>();

/** Says what the jobs of [type] are (a module calls it when it loads; calling it again replaces it). */
export function registerTaskKind(type: string, kind: TaskKind): void {
    if (typeof kind?.kind !== "string" || !/^[a-z][a-z0-9_-]{0,39}$/.test(kind.kind)) {
        throw new Error(`The task kind of "${type}" must be lowercase letters, digits, "_" or "-" (at most 40)`);
    }
    kinds.set(type, kind);
}

export function taskKindOf(type: string): TaskKind | null {
    return kinds.get(type) ?? null;
}

/** Tests only. */
export function clearTaskKinds(): void {
    kinds.clear();
}

function iso(date: Date | string | null | undefined): string | null {
    return date === null || date === undefined ? null : new Date(date).toISOString();
}

function payloadOf(job: Job): unknown {
    try {
        return JSON.parse(job.payload);
    } catch {
        return null;
    }
}

/** What the work of [job] gave (null: its type says nothing more, or its outcome failed to read). */
async function outcomeOf(job: Job): Promise<TaskOutcome | null> {
    const registered = taskKindOf(job.type);
    if (!registered?.outcome) return null;
    return registered.outcome(job, payloadOf(job)).catch(() => null);
}

/** For the worker, once a job ended well: "failed" when its work failed as a whole (kept in jobs.outcome), null otherwise. */
export async function settledOutcomeOf(job: Job): Promise<"failed" | null> {
    return (await outcomeOf(job))?.state === "failed" ? "failed" : null;
}

/** The task of [job] in words, with what its work gave (an outcome that fails is left out: the state of the queue stays). */
export async function describeTask(job: Job): Promise<TaskView> {
    const registered = taskKindOf(job.type);
    const outcome = await outcomeOf(job);
    let queueState = taskStateOf(job.status);
    if (queueState === "done" && job.outcome === "failed") queueState = "failed";
    // The work only speaks once the queue ran it (a job waiting to try again is still waiting)
    const state = outcome?.state !== undefined && queueState !== "waiting" && queueState !== "canceled" ? outcome.state : queueState;
    return {
        id: job.id,
        kind: registered?.kind ?? "task",
        title: job.title ?? null,
        state,
        retrying: job.status === "failed",
        reason: state === "failed" ? (outcome?.reason ?? null) : null,
        result: outcome?.result ?? null,
        link: outcome?.link ?? null,
        created_date: iso(job.created_date),
        finished_at: iso(job.finished_at),
    };
}
