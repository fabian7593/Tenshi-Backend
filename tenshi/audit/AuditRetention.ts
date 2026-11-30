import ConfigManager, { AppConfig } from "tenshi/config/ConfigManager";
import { Database } from "tenshi/persistance/TypeORMConnection";

/*
    Retention of the audit trail, by the daily job "tenshi:purge-audit-logs" (module audit; in a
    cluster only the first process runs it):

      - the ordinary rows older than AUDIT.RETENTION_DAYS are deleted (0 = keep them);
      - the security events (is_security = 1) older than AUDIT.SECURITY_RETENTION_DAYS (0 = keep
        them). They are never kept for less time than the ordinary rows.

    Deleted in batches of 5 000 so a large table never holds a long lock.
*/

const BATCH = 5000;
/** At most this many batches per run (500 000 rows); the next run goes on. */
const MAX_BATCHES = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The days the security events are kept (0 = forever): never less than the ordinary rows. */
export function securityRetentionDays(config: AppConfig = ConfigManager.getInstance().getConfig()): number {
    const ordinary = Number(config.AUDIT?.RETENTION_DAYS ?? 0);
    const security = Number(config.AUDIT?.SECURITY_RETENTION_DAYS ?? 0);
    if (!Number.isFinite(ordinary) || !Number.isFinite(security) || ordinary <= 0 || security <= 0) {
        return 0;
    }
    return Math.max(ordinary, security);
}

async function purgeBefore(isSecurity: 0 | 1, before: Date): Promise<number> {
    const dataSource = await Database.getInstance();
    let deleted = 0;
    for (let batch = 0; batch < MAX_BATCHES; batch++) {
        const result = await dataSource.query(
            "DELETE FROM audit_logs WHERE is_security = ? AND created_date < ? LIMIT " + BATCH, [isSecurity, before]);
        const affected = Number(result?.affectedRows ?? 0);
        deleted += affected;
        if (affected < BATCH) break;
    }
    return deleted;
}

/** Deletes the audit rows past their retention. Returns how many were deleted. */
export async function purgeOldAuditLogs(now: Date = new Date()): Promise<number> {
    const config = ConfigManager.getInstance().getConfig();
    const days = Number(config.AUDIT?.RETENTION_DAYS ?? 0);
    let deleted = 0;
    if (Number.isFinite(days) && days > 0) {
        deleted += await purgeBefore(0, new Date(now.getTime() - days * DAY_MS));
    }
    const securityDays = securityRetentionDays(config);
    if (securityDays > 0) {
        deleted += await purgeBefore(1, new Date(now.getTime() - securityDays * DAY_MS));
    }
    return deleted;
}
