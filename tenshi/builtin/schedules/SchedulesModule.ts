import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { Schedule } from "@TenshiJS/entity/Schedule";
import { ScheduleRun } from "@TenshiJS/entity/ScheduleRun";
import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import ScheduleRoutes from "@TenshiJS/builtin/schedules/routers/ScheduleRoutes";
import { schedulePrivacyHandler } from "@TenshiJS/builtin/schedules/privacy/SchedulePrivacy";
import { declareScheduleNotices } from "@TenshiJS/builtin/schedules/services/ScheduleNotices";
import { SCHEDULE_RUN_JOB } from "@TenshiJS/builtin/schedules/services/ScheduleService";
import { handleScheduleRun, purgeScheduleRuns, runDueSchedules } from "@TenshiJS/builtin/schedules/services/ScheduleWorker";
import { SCHEDULE_USE_PERMISSION } from "@TenshiJS/builtin/schedules/utils/SchedulePermissions";

/**
 * Module schedules (3.1.26): what a person has in the application runs by itself for them, every day, some days of the week or a day
 * of the month: a task of the AI (module ai) or a dashboard (module reports). What can be scheduled is a list the modules fill
 * (tenshi/schedules/ScheduleKinds.ts), so a SaaS adds its own.
 */
export const schedulesModule = defineModule({
    name: "schedules",
    version: "2.1.0",
    description: "Tasks of the AI and dashboards that run by themselves for each person",
    dependsOn: ["queue"],
    routes: () => [new ScheduleRoutes()],
    disabledMessage: ConstMessagesJson.SCHEDULES_DISABLED,
    entities: [Schedule, ScheduleRun],
    migrations: [coreModuleMigrationsDir("schedules")],
    onLoad: () => declareScheduleNotices(),
    queueHandlers: (queue) => queue.register(SCHEDULE_RUN_JOB, handleScheduleRun, { queue: "ai", maxAttempts: 3 }),
    jobs: [
        { name: "tenshi:schedules", cron: "* * * * *", handler: () => runDueSchedules() },
        { name: "tenshi:purge-schedule-runs", cron: "20 4 * * *", handler: () => purgeScheduleRuns() },
    ],
    privacy: [schedulePrivacyHandler],
    permissions: [
        { key: SCHEDULE_USE_PERMISSION, scope: "organization", grantTo: ["admin", "client"], description: "Schedule what one may already use (tasks of the AI, dashboards) to run by itself, for oneself" },
    ],
    auditedActions: ["schedule.created", "schedule.updated", "schedule.deleted"],
});
