import { OrganizationMember } from "@TenshiJS/entity/OrganizationMember";
import { Request, IAdapterFromBody } from "@TenshiJS/modules/index";
import { MemberPerson } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";

/**
 * The body of the routes of OrganizationMember as an entity, and the entity as the answer (made with
 * the generator of automation/, then limited by hand). The body never chooses the organization (the
 * one of the token) nor, on a change, the user: only who to add, the role and the state.
 */
export default class OrganizationMemberDTO implements IAdapterFromBody {
    req: Request;

    constructor(req: Request) {
        this.req = req;
    }

    // POST: who to add (user_id or email) and the role (role_code)
    entityFromPostBody(): { user_id?: unknown; email?: unknown; role_code?: unknown } {
        const source = this.req.body ?? {};
        return { user_id: source.user_id, email: source.email, role_code: source.role_code };
    }

    // PUT: the new role and / or state
    entityFromPutBody(): { role_code?: unknown; status?: unknown } {
        const source = this.req.body ?? {};
        return { role_code: source.role_code, status: source.status };
    }

    // GET. [person] is the account behind the membership (first_name, last_name, email of users): null in each when it is gone
    entityToResponse(entity: OrganizationMember, person: MemberPerson | null = null): any {
        return {
            id: entity.id,
            organization_id: entity.organization_id,
            user_id: entity.user_id,
            first_name: person?.first_name ?? null,
            last_name: person?.last_name ?? null,
            email: person?.email ?? null,
            role_code: entity.role_code,
            status: entity.status,
            suspended_reason: entity.status === "suspended" ? (entity.suspended_reason ?? null) : null,
            added_by: entity.added_by,
            last_used_at: entity.last_used_at,
            created_date: entity.created_date,
            updated_date: entity.updated_date,
        };
    }

    entitiesToResponse(entities: OrganizationMember[] | null): any[] {
        if (!entities) return [];
        return entities.map(entity => this.entityToResponse(entity));
    }
}
