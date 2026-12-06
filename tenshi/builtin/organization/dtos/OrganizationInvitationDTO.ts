import { OrganizationInvitation } from "@TenshiJS/entity/OrganizationInvitation";
import { Request, IAdapterFromBody } from "@TenshiJS/modules/index";
import { OrganizationInvitationRepository } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";
import { canResendInvitation, invitationState } from "@TenshiJS/builtin/organization/utils/InvitationState";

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
    entityFromPostBody(): { email?: unknown; role_code?: unknown; send_email?: unknown } {
        const source = this.req.body ?? {};
        return { email: source.email, role_code: source.role_code, send_email: source.send_email };
    }

    // PUT (the token of POST /organization_invitation/accept)
    entityFromPutBody(): { token?: unknown } {
        return { token: (this.req.body ?? {}).token };
    }

    // GET. status is the state of the screens: pending, accepted, expired (calculated from expires_at) or canceled
    entityToResponse(entity: OrganizationInvitation, invitedByName?: string | null): any {
        const status = invitationState(entity);
        return {
            id: entity.id,
            organization_id: entity.organization_id,
            email: entity.email,
            role_code: entity.role_code,
            status,
            expires_at: entity.expires_at,
            can_resend: canResendInvitation(status),
            resend_count: Number(entity.resend_count ?? 0),
            last_sent_at: entity.last_sent_at ?? null,
            invited_by: entity.invited_by,
            ...(invitedByName === undefined ? {} : { invited_by_name: invitedByName }),
            accepted_by: entity.accepted_by,
            accepted_date: entity.accepted_date,
            revoked_date: entity.revoked_date,
            created_date: entity.created_date,
        };
    }

    /** GET get_all: who invited each one of the page (invited_by_name), from one query for the whole page */
    async enrichPage(rows: any[], entities: OrganizationInvitation[]): Promise<any[]> {
        const names = await new OrganizationInvitationRepository().namesOf(entities.map(entity => entity.invited_by));
        return rows.map((row, index) => ({ ...row, invited_by_name: this.nameOf(names, entities[index]) }));
    }

    /** The name of who invited [entity] (null when nobody did or the account no longer exists) */
    nameOf(names: Map<string, string | null>, entity: OrganizationInvitation): string | null {
        return entity.invited_by === null || entity.invited_by === undefined ? null : (names.get(entity.invited_by) ?? null);
    }

    entitiesToResponse(entities: OrganizationInvitation[] | null): any[] {
        if (!entities) return [];
        return entities.map(entity => this.entityToResponse(entity));
    }
}
