import { Job } from "@TenshiJS/entity/Job";
import { maskSensitiveFields } from "@TenshiJS/utils/sensitiveFields";

/** A job as the admin routes answer it. The payload is shown with the sensitive fields as "***". */
export function jobToResponse(job: Job): Record<string, unknown> {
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
    };
}
