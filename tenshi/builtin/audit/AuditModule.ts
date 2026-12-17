import { defineModule } from "@TenshiJS/modules/defineModule";
import { AuditLog } from "@TenshiJS/entity/AuditLog";
import { registerAuditSubscribers } from "@TenshiJS/audit/AuditSubscribers";
import { purgeOldAuditLogs } from "@TenshiJS/audit/AuditRetention";
import AuditRoutes from "@TenshiJS/builtin/audit/routers/AuditRoutes";
import { auditPrivacyHandler } from "@TenshiJS/builtin/audit/privacy/AuditPrivacy";
import { AUDIT_DATASETS } from "@TenshiJS/builtin/audit/reports/AuditDatasets";

/**
 * Core module audit: who did what, when and from where (table audit_logs). Always on.
 *
 * The generic changes (entity.created / updated / deleted) follow AUDIT.ENABLED. The security events
 * (tenshi/audit/SecurityEvents.ts) and the auditedActions of every module are written always.
 */
export const auditModule = defineModule({
    name: "audit",
    version: "2.0.0",
    description: "The audit trail: who did what, when and from where",
    core: true,
    routes: () => [new AuditRoutes()],
    entities: [AuditLog],
    jobs: [
        // The audit rows past AUDIT.RETENTION_DAYS, and the security events past AUDIT.SECURITY_RETENTION_DAYS (0 = keep them)
        { name: "tenshi:purge-audit-logs", cron: "40 3 * * *", handler: () => purgeOldAuditLogs() },
    ],
    subscribers: (bus) => registerAuditSubscribers(bus),
    privacy: [auditPrivacyHandler],
    // 3.1.25: what it opens to the reports (module reports)
    datasets: AUDIT_DATASETS,
    permissions: [
        { module: "AUDIT", actions: ["GET_ALL"], description: "Read the audit trail" },
        { key: "ui.audit", description: "The screen of the audit trail" },
    ],
    auditedActions: ["config.changed", "module.enabled", "module.disabled"],
});
