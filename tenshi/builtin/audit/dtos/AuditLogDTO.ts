import { Request, IAdapterFromBody } from "@TenshiJS/modules/index";
import { AuditLog } from "@TenshiJS/entity/AuditLog";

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
            ip_address: entity.ip_address,
            request_id: entity.request_id,
        };
    }

    entitiesToResponse(entities: AuditLog[] | null): any {
        return (entities ?? []).map(entity => this.entityToResponse(entity));
    }
}
