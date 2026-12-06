import { EntityManager } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { AuditLog } from "tenshi/entity/AuditLog";
import { EventContext } from "tenshi/events/TenshiEvents";
import { maskSensitiveFields } from "tenshi/utils/sensitiveFields";
import { insertLogBackend } from "tenshi/utils/logsUtils";
import { maskSecretsForLog } from "tenshi/utils/httpUtils";
import { isMandatoryAuditAction, isSecurityAction } from "tenshi/audit/SecurityEvents";

/*
    Writes one row of audit_logs. The subscribers of AuditSubscribers.ts call it for every event worth
    auditing; a module can also call it directly for an action without an event.

    - AUDIT.ENABLED=false: only the mandatory rows are written: the security events and the
      auditedActions of the modules (see SecurityEvents.ts). The security events are marked
      is_security = 1 (they are kept for AUDIT.SECURITY_RETENTION_DAYS).
    - The changes are masked (AUDIT.MASK_FIELDS) and cut to fit the column.
    - It never throws: an audit row that cannot be written is reported in the logs table, and the
      request that caused it goes on (the alternative, failing the request, would turn an audit
      problem into an outage).
*/

/** One audited action. */
export interface AuditEntry {
    /** The event name ("entity.updated", "user.logged_in"...) or another short verb */
    action: string;
    entity?: string | null;
    entityId?: string | number | null;
    /** What changed or the details of the action (masked before it is stored) */
    changes?: unknown;
    context: EventContext;
    /** Who did it when the context has nobody (a login: the user that logs in) */
    actorId?: string | number | null;
    /** A security event (default: the action is one of SECURITY_AUDIT_ACTIONS) */
    security?: boolean;
}

/** Largest JSON text stored in audit_logs.changes (the column is TEXT: 65 535 bytes). */
const MAX_CHANGES_CHARS = 16000;

function cut(value: unknown, max: number): string | null {
    if (value === undefined || value === null || value === "") return null;
    const text = String(value);
    return text.length <= max ? text : text.slice(0, max);
}

/**
 * What the row says changed. On a support visit of the super admin every row also says via "support" and the visit, so the company
 * can tell what was done during it (a change that is not an object is kept under "value").
 */
function auditChangesOf(entry: AuditEntry): unknown {
    const support = entry.context?.support;
    const plain = entry.changes !== undefined && entry.changes !== null && typeof entry.changes === "object" && !Array.isArray(entry.changes);
    if (!support) return entry.changes === undefined ? null : entry.changes;
    const base = plain ? entry.changes as Record<string, unknown> : entry.changes === undefined || entry.changes === null ? {} : { value: entry.changes };
    return { ...base, via: "support", support_visit_id: support.visitId };
}

/** The row of an entry (masked, cut to the columns). */
export function auditRowOf(entry: AuditEntry): AuditLog {
    const row = new AuditLog();
    row.actor_id = cut(entry.context?.actorId ?? entry.actorId, 100);
    row.actor_role = cut(entry.context?.actorRole, 100);
    row.action = cut(entry.action, 60) ?? "unknown";
    row.entity = cut(entry.entity, 100);
    row.entity_id = cut(entry.entityId, 100);
    const changesOfEntry = auditChangesOf(entry);
    let changes = changesOfEntry === null ? null : JSON.stringify(maskSensitiveFields(changesOfEntry));
    if (changes !== null && changes.length > MAX_CHANGES_CHARS) {
        changes = JSON.stringify({ truncated: true, preview: changes.slice(0, MAX_CHANGES_CHARS - 100) });
    }
    row.changes = changes;
    row.ip_address = cut(entry.context?.ipAddress, 45);
    row.request_id = cut(entry.context?.requestId, 64);
    row.api_key_id = cut(entry.context?.apiKeyId, 64);
    row.is_security = entry.security ?? isSecurityAction(row.action);
    // The time of the app (the retention job compares with it too)
    row.created_date = new Date();
    return row;
}

/**
 * Writes [entry] to audit_logs. Pass [manager] to write it inside a transaction (it is then rolled
 * back with the rest).
 */
export async function recordAudit(entry: AuditEntry, manager: EntityManager | null = null): Promise<void> {
    try {
        // The security events and the actions the modules declare are written even when the audit is off
        if (ConfigManager.getInstance().getConfig().AUDIT?.ENABLED === false &&
            entry?.security !== true && !isMandatoryAuditAction(String(entry?.action ?? ""))) {
            return;
        }
        const target = manager ?? (await Database.getInstance()).manager;
        await target.getRepository(AuditLog).insert(auditRowOf(entry));
    } catch (error: any) {
        await insertLogBackend("recordAudit", "AuditRecorder",
            `The audit row of "${entry?.action}" could not be written: ${maskSecretsForLog(String(error?.message ?? error))}`,
            500, "ERROR", null, null);
    }
}
