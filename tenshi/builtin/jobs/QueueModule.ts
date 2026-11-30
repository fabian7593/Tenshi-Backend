import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { Job } from "@TenshiJS/entity/Job";
import { purgeOldJobs } from "@TenshiJS/queue/JobRetention";
import EmailService from "@TenshiJS/services/EmailServices/EmailService";
import JobRoutes from "@TenshiJS/builtin/jobs/routers/JobRoutes";

/**
 * Module queue: the durable job queue in the database (table jobs) and its admin routes. The email
 * (EMAIL.USE_QUEUE), the outgoing webhooks, the payments and the durable subscribers of the event
 * bus use it. While it is off its worker takes no jobs (they wait in the table).
 */
export const queueModule = defineModule({
    name: "queue",
    version: "2.0.0",
    description: "The durable job queue (retries, backoff, dead jobs)",
    enabledByDefault: true,
    routes: () => [new JobRoutes()],
    entities: [Job],
    migrations: [coreModuleMigrationsDir("queue")],
    jobs: [
        // Finished jobs of the queue (QUEUE.RETENTION_DAYS) and dead ones (QUEUE.DEAD_RETENTION_DAYS)
        { name: "tenshi:purge-jobs", cron: "50 3 * * *", handler: () => purgeOldJobs() },
    ],
    // The emails queued with EMAIL.USE_QUEUE
    queueHandlers: (queue) => EmailService.registerQueueHandler(queue),
    permissions: [{ module: "JOB", actions: ["GET_ALL", "GET_BY_ID", "UPDATE"], description: "See and retry the jobs" }],
});
