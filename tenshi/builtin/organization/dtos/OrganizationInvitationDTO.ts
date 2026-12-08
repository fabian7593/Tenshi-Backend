import { hideAgencyAuthors } from "@TenshiJS/builtin/organization/services/AgencyPrivacy";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";
import { OrganizationInvitation } from "@TenshiJS/entity/OrganizationInvitation";
import { Request, IAdapterFromBody } from "@TenshiJS/modules/index";
import { OrganizationInvitationRepository } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";
import { canResendInvitation, invitationState } from "@TenshiJS/builtin/organization/utils/InvitationState";
import type { ListCondition, ListQuery } from "@TenshiJS/generics/ListQuery";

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
        return hideAgencyAuthors(currentOrganizationId(), rows.map((row, index) => ({ ...row, invited_by_name: this.nameOf(names, entities[index]) })));
    }

    /**
     * GET get_all?status=: the filter means the state the answer shows. The column says "pending" until the invitation is
     * accepted or canceled, so ?status=pending keeps only the ones whose date has not passed, and ?status=expired the
     * pending ones whose date passed (the same rule as invitationState).
     */
    adjustListQuery(list: ListQuery, now: Date): ListQuery {
        const status = list.conditions.find(condition => condition.column === "status" && condition.op === "eq");
        if (status === undefined || (status.value !== "pending" && status.value !== "expired")) return list;
        const others = list.conditions.filter(condition => condition !== status && condition.column !== "expires_at");
        const date: ListCondition = status.value === "pending"
            ? { column: "expires_at", op: "gte", value: new Date(now.getTime() + 1) }
            : { column: "expires_at", op: "lte", value: now };
        return { ...list, conditions: [...others, { column: "status", op: "eq", value: "pending" }, date] };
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
