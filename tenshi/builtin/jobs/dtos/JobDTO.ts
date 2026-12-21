import { Job } from "@TenshiJS/entity/Job";
import { maskSensitiveFields } from "@TenshiJS/utils/sensitiveFields";
import { TaskView } from "@TenshiJS/queue/TaskKinds";

/** The names of who started the jobs of a page and of their companies, by id (the admin list shows them). */
export interface JobPeople {
    users: Map<string, string>;
    organizations: Map<string, string>;
}

/**
 * A job as the admin routes answer it. The payload is shown with the sensitive fields as "***". [task] is the job in
 * words (its state, kind and reason); [people] the names of who started it and of its company.
 */
export function jobToResponse(job: Job, task: TaskView | null = null, people: JobPeople | null = null): Record<string, unknown> {
    let payload: unknown = null;
    try {
        payload = maskSensitiveFields(JSON.parse(job.payload));
    } catch {
        payload = "(not valid JSON)";
    }
    return {
        id: job.id,
        queue: job.queue,
        type: job.type,
        status: job.status,
        attempts: Number(job.attempts),
        max_attempts: Number(job.max_attempts),
        run_at: job.run_at,
        locked_by: job.locked_by,
        locked_until: job.locked_until,
        last_error: job.last_error,
        idempotency_key: job.idempotency_key,
        payload,
        created_date: job.created_date,
        updated_date: job.updated_date,
        finished_at: job.finished_at,
        // Phase 4: who started it, in which company, and the job in words
        title: job.title ?? null,
        user_id: job.user_id ?? null,
        organization_id: job.organization_id ?? null,
        started_by: job.user_id ? (people?.users.get(job.user_id) ?? null) : null,
        organization: job.organization_id ? (people?.organizations.get(job.organization_id) ?? null) : null,
        ...(task === null ? {} : { kind: task.kind, state: task.state, retrying: task.retrying, reason: task.reason, result: task.result }),
    };
}

/** A task of My tasks: the job in words, never its payload or its technical error. */
export function taskToResponse(task: TaskView): Record<string, unknown> {
    return { ...task };
}
