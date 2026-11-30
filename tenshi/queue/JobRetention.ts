/*
    Housekeeping of the job queue: deletes old finished jobs by QUEUE.RETENTION_DAYS.
*/
import ConfigManager from "tenshi/config/ConfigManager";
import { JobRepository } from "tenshi/queue/JobRepository";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes the finished jobs older than QUEUE.RETENTION_DAYS (succeeded, canceled) and the dead ones
 * older than QUEUE.DEAD_RETENTION_DAYS. 0 keeps them. The daily job tenshi:purge-jobs calls it.
 */
export async function purgeOldJobs(now: Date = new Date(), repository: JobRepository = new JobRepository()): Promise<number> {
    const queue = ConfigManager.getInstance().getConfig().QUEUE;
    const finishedBefore = queue.RETENTION_DAYS > 0 ? new Date(now.getTime() - queue.RETENTION_DAYS * DAY_MS) : null;
    const deadBefore = queue.DEAD_RETENTION_DAYS > 0 ? new Date(now.getTime() - queue.DEAD_RETENTION_DAYS * DAY_MS) : null;
    return repository.purge(finishedBefore, deadBefore);
}
