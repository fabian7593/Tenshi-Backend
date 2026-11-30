import { GenericRepository } from "@TenshiJS/modules/index";
import { Organization } from "@TenshiJS/entity/Organization";
import { OrganizationMember } from "@TenshiJS/entity/OrganizationMember";
import { OrganizationInvitation } from "@TenshiJS/entity/OrganizationInvitation";

/*
    The repositories of the module organizations (multi-tenant). Every method runs inside
    the transaction in course (withTransaction).

    OrganizationMember and OrganizationInvitation are tenant entities (their organization_id): their
    generic methods only reach the organization of the request, or the one of runWithTenant(). The
    only query here that reaches every organization is the one by the token of an invitation: the
    token itself is the proof (whoever has it was invited).
*/

/** The organizations (shared: not a tenant entity, the platform lists them all). */
export class OrganizationRepository extends GenericRepository {

    constructor() {
        super(Organization);
    }

    /** The organization [id] (not deleted), or null. */
    async findOrganization(id: string): Promise<Organization | null> {
        return (await this.findById(id, true)) ?? null;
    }
}

/** The members of the organizations (a tenant entity). */
export class OrganizationMemberRepository extends GenericRepository {

    constructor() {
        super(OrganizationMember);
    }

    /** The membership of [userId] in the organization of the context (any state), or null. */
    async findOfUser(userId: string): Promise<OrganizationMember | null> {
        return (await this.findByOptions(false, false, { where: { user_id: userId } })) ?? null;
    }
}

/** The invitations (a tenant entity). */
export class OrganizationInvitationRepository extends GenericRepository {

    constructor() {
        super(OrganizationInvitation);
    }

    /** The invitation of the token hash [tokenHash] in ANY organization, locked until the commit; or null. */
    async lockByTokenHash(tokenHash: string): Promise<OrganizationInvitation | null> {
        const manager = await this.getEntityManager();
        const rows = await manager.query(
            "SELECT * FROM organization_invitations WHERE token_hash = ? AND is_deleted = 0 LIMIT 1 FOR UPDATE", [tokenHash]);
        return rows.length > 0 ? Object.assign(new OrganizationInvitation(), rows[0]) : null;
    }
}
