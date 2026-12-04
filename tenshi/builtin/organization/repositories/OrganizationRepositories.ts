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

    /** B7: the organization [id] locked until the commit (inside a transaction), or null. A closing, an undo and the job serialize on it. */
    async lockOrganization(id: string): Promise<Organization | null> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT * FROM organizations WHERE id = ? AND is_deleted = 0 LIMIT 1 FOR UPDATE", [id]);
        return rows.length > 0 ? Object.assign(new Organization(), rows[0]) : null;
    }

    /** B7: the ids of the active organizations whose scheduled closing day has come (at most [limit], oldest first). */
    async dueClosings(now: Date, limit: number): Promise<string[]> {
        const manager = await this.getEntityManager();
        const rows: Array<{ id: string }> = await manager.query(
            "SELECT id FROM organizations WHERE status = 'active' AND is_deleted = 0 AND closing_at IS NOT NULL AND closing_at <= ? ORDER BY closing_at LIMIT ?",
            [now, limit]);
        return rows.map(row => row.id);
    }

    /** B7: how many active members the organization has (they lose access when it closes). */
    async countActiveMembers(id: string): Promise<number> {
        const manager = await this.getEntityManager();
        const rows = await manager.query(
            "SELECT COUNT(*) AS total FROM organization_members WHERE organization_id = ? AND status = 'active' AND is_deleted = 0", [id]);
        return Number(rows[0]?.total ?? 0);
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

    /** The invitation [id] of the organization [organizationId] (never another one), locked until the commit; or null. */
    async lockInOrganization(organizationId: string, id: number): Promise<OrganizationInvitation | null> {
        const manager = await this.getEntityManager();
        const rows = await manager.query(
            "SELECT * FROM organization_invitations WHERE id = ? AND organization_id = ? AND is_deleted = 0 LIMIT 1 FOR UPDATE", [id, organizationId]);
        return rows.length > 0 ? Object.assign(new OrganizationInvitation(), rows[0]) : null;
    }
}
