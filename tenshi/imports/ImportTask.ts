import { DataImport } from "tenshi/entity/DataImport";
import { Job } from "tenshi/entity/Job";
import { registerTaskKind, TaskOutcome, TaskState } from "tenshi/queue/TaskKinds";
import { OwnedTaskRepository } from "tenshi/uploads/OwnedTaskRepository";
import { CSV_IMPORT_JOB } from "tenshi/imports/ImportService";

/*
    The job of an import in My tasks: the kind "import", and what the import really gave. The job ends well even when the
    import failed as a whole (a file without a required column), so the state and the reason come from the import row,
    with how many rows went in and how many had errors.
*/

const STATE_OF: Readonly<Record<string, TaskState | undefined>> = { completed: "done", failed: "failed", running: "working" };

/** What an import gave, for its job. Null when the import is gone or belongs to someone else. */
export async function importOutcome(job: Job, payload: { importId?: unknown } | null,
                                    repository: OwnedTaskRepository<DataImport> = new OwnedTaskRepository<DataImport>(DataImport)): Promise<TaskOutcome | null> {
    const id = Number(payload?.importId);
    if (!Number.isInteger(id) || id < 1) return null;
    const row = await repository.findForJob(id);
    // The job and its import were started by the same person in the same company: anything else is not shown
    if (row === null || row.user_id !== job.user_id || (row.tenant_id ?? null) !== (job.organization_id ?? null)) return null;
    return {
        state: STATE_OF[row.status],
        reason: row.status === "failed" ? row.error_message : null,
        result: { rows: row.processed_rows, added: row.imported_rows, failed: row.failed_rows },
        link: { kind: "import", id: row.id },
    };
}

/** Called by the module uploads when it loads. */
export function registerImportTaskKind(): void {
    registerTaskKind(CSV_IMPORT_JOB, { kind: "import", outcome: (job, payload) => importOutcome(job, payload) });
}
