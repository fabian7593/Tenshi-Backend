import { OrganizationInvitation } from "@TenshiJS/entity/OrganizationInvitation";
import { Request, IAdapterFromBody } from "@TenshiJS/modules/index";

/**
 * The body of the routes of OrganizationInvitation as an entity, and the entity as the answer (made
 * with the generator of automation/, then limited by hand). The answer never has the token hash: the
 * token itself is shown once, when the invitation is created.
 */
export default class OrganizationInvitationDTO implements IAdapterFromBody {
    req: Request;

    constructor(req: Request) {
        this.req = req;
    }

    // POST: who to invite and the role it gets
    entityFromPostBody(): { email?: unknown; role_code?: unknown } {
        const source = this.req.body ?? {};
        return { email: source.email, role_code: source.role_code };
    }

    // PUT (the token of POST /organization_invitation/accept)
    entityFromPutBody(): { token?: unknown } {
        return { token: (this.req.body ?? {}).token };
    }

    // GET
    entityToResponse(entity: OrganizationInvitation): any {
        return {
            id: entity.id,
            organization_id: entity.organization_id,
            email: entity.email,
            role_code: entity.role_code,
            status: entity.status,
            expires_at: entity.expires_at,
            invited_by: entity.invited_by,
            accepted_by: entity.accepted_by,
            accepted_date: entity.accepted_date,
            revoked_date: entity.revoked_date,
            created_date: entity.created_date,
        };
    }

    entitiesToResponse(entities: OrganizationInvitation[] | null): any[] {
        if (!entities) return [];
        return entities.map(entity => this.entityToResponse(entity));
    }
}
