import { Request, IAdapterFromBody } from "@TenshiJS/modules/index";
import { AuditLog } from "@TenshiJS/entity/AuditLog";
import { requestLanguage } from "@TenshiJS/i18n/ActiveLanguages";
import { plainIp } from "@TenshiJS/utils/httpUtils";
import { auditNames } from "@TenshiJS/builtin/audit/services/AuditNames";

/** The audit rows as the API answers them (read only: nothing is created from a body). */
export default class AuditLogDTO implements IAdapterFromBody {
    constructor(private readonly req: Request) {}

    entityFromPostBody(): any {
        return {};
    }

    entityFromPutBody(): any {
        return {};
    }

    entityToResponse(entity: AuditLog): any {
        let changes: unknown = null;
        try {
            changes = entity.changes ? JSON.parse(entity.changes) : null;
        } catch {
            changes = entity.changes;
        }
        return {
            id: entity.id,
            created_date: entity.created_date,
            action: entity.action,
            actor_id: entity.actor_id,
            actor_role: entity.actor_role,
            entity: entity.entity,
            entity_id: entity.entity_id,
            is_security: Boolean(Number(entity.is_security)),
            changes,
            ip_address: entity.ip_address === null || entity.ip_address === undefined ? null : plainIp(entity.ip_address),
            request_id: entity.request_id,
        };
    }

    /** The names of who did it and of what it was about, for the whole page at once. */
    async enrichPage(rows: any[], entities: AuditLog[]): Promise<any[]> {
        const names = await auditNames(entities, requestLanguage(this.req.headers?.["accept-language"]));
        return rows.map((row, index) => ({ ...row, ...names[index] }));
    }

    entitiesToResponse(entities: AuditLog[] | null): any {
        return (entities ?? []).map(entity => this.entityToResponse(entity));
    }
}
