import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { EmailAnnouncement } from "@TenshiJS/entity/EmailAnnouncement";
import EmailRoutes from "@TenshiJS/builtin/email/routers/EmailRoutes";
import EmailOperationsRoutes from "@TenshiJS/builtin/email/routers/EmailOperationsRoutes";
import { ANNOUNCEMENT_JOB, AnnouncementService } from "@TenshiJS/builtin/email/services/AnnouncementService";

/**
 * Sample module email: an administrator sends an email to the users (the email service itself is part of the core). Phase 4: the
 * Email screen of the super admin (whether email works, a test email) and the announcements (table email_announcements, sent by
 * the queue).
 */
export const emailModule = defineModule({
    name: "email",
    version: "2.1.0",
    description: "Send emails to the users from the API",
    enabledByDefault: true,
    routes: () => [new EmailRoutes(), new EmailOperationsRoutes()],
    entities: [EmailAnnouncement],
    migrations: [coreModuleMigrationsDir("email")],
    queueHandlers: (queue) => queue.register(ANNOUNCEMENT_JOB, (payload: { announcementId: number }) =>
        new AnnouncementService().deliver(Number(payload?.announcementId)), { queue: "email", maxAttempts: 5 }),
    permissions: [{ module: "SEND_MAIL", actions: ["CREATE"], description: "Send emails" }],
    auditedActions: ["email.announcement_sent"],
});
