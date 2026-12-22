import { GenericRepository } from "@TenshiJS/modules/index";
import { Organization } from "@TenshiJS/entity/Organization";
import { OrganizationMember } from "@TenshiJS/entity/OrganizationMember";
import { OrganizationInvitation } from "@TenshiJS/entity/OrganizationInvitation";
import { OrganizationSupportVisit, SupportMode } from "@TenshiJS/entity/OrganizationSupportVisit";
import { SelectQueryBuilder } from "typeorm";
import { ListQuery, applyListQuery, ensureListJoin } from "@TenshiJS/generics/ListQuery";
import { MEMBER_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { hiddenAgencyPeopleSql } from "@TenshiJS/tenancy/AgencyAccess";
import { quoteIdentifier } from "@TenshiJS/persistance/MigrationHelpers";

/** The branding columns saveBranding may write: the only names that reach its SQL. */
const BRANDING_COLUMNS = ["slug", "display_name", "accent_color", "hide_powered_by", "logo_storage_key", "logo_content_type", "logo_width", "logo_height",
    "custom_domain", "custom_domain_status", "custom_domain_token", "custom_domain_verified_at", "custom_domain_checked_at", "custom_domain_failures"] as const;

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

    /**
     * B7: the ids of the organizations whose scheduled closing day has come (at most [limit], oldest first). A suspended one closes on
     * its day too: suspending it never moves the closing.
     */
    async dueClosings(now: Date, limit: number): Promise<string[]> {
        const manager = await this.getEntityManager();
        const rows: Array<{ id: string }> = await manager.query(
            "SELECT id FROM organizations WHERE status IN ('active', 'suspended') AND is_deleted = 0 AND closing_at IS NOT NULL AND closing_at <= ? ORDER BY closing_at LIMIT ?",
            [now, limit]);
        return rows.map(row => row.id);
    }

    /** 2.1l.1: the row of the organization [id] with its branding columns, or null (it never says whether a closed one exists: the callers decide). */
    async findBranding(id: string): Promise<Organization | null> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT * FROM organizations WHERE id = ? AND is_deleted = 0 LIMIT 1", [id]);
        return rows.length > 0 ? Object.assign(new Organization(), { ...rows[0], hide_powered_by: Number(rows[0].hide_powered_by) === 1 }) : null;
    }

    /** 2.1l.1: the organization that has [slug], or null. */
    async findBySlug(slug: string): Promise<Organization | null> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT * FROM organizations WHERE slug = ? AND is_deleted = 0 LIMIT 1", [slug]);
        return rows.length > 0 ? Object.assign(new Organization(), { ...rows[0], hide_powered_by: Number(rows[0].hide_powered_by) === 1 }) : null;
    }

    /** 2.1q: the organization that has the custom domain [domain], in any state (a closed one too: the callers decide), or null. */
    async findByCustomDomain(domain: string): Promise<Organization | null> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT * FROM organizations WHERE custom_domain = ? LIMIT 1", [domain]);
        return rows.length > 0 ? Object.assign(new Organization(), { ...rows[0], hide_powered_by: Number(rows[0].hide_powered_by) === 1 }) : null;
    }

    /** 2.1q: the row [id] locked until the commit, deleted or not (the company that holds a domain another one proved). */
    async lockDomainHolder(id: string): Promise<Organization | null> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT * FROM organizations WHERE id = ? LIMIT 1 FOR UPDATE", [id]);
        return rows.length > 0 ? Object.assign(new Organization(), rows[0]) : null;
    }

    /** 2.1q: gives the organization [id] the token [token] unless it has one already, and answers the one it has. */
    async domainTokenOf(id: string, token: string): Promise<string> {
        const manager = await this.getEntityManager();
        await manager.query("UPDATE organizations SET custom_domain_token = ? WHERE id = ? AND custom_domain_token IS NULL", [token, id]);
        const rows: Array<{ custom_domain_token: string | null }> = await manager.query("SELECT custom_domain_token FROM organizations WHERE id = ? LIMIT 1", [id]);
        return rows[0]?.custom_domain_token ?? token;
    }

    /**
     * 2.1q: the domains the daily check looks at: proved once (verified or failed), of a company that is not closed, last checked before
     * [before]. At most [limit] after the id [afterId], in the order of the id, so one pass sees each of them once.
     */
    async dueDomainChecks(before: Date, afterId: string, limit: number): Promise<Organization[]> {
        const manager = await this.getEntityManager();
        const rows = await manager.query(
            "SELECT * FROM organizations WHERE custom_domain_status IN ('verified', 'failed') AND custom_domain IS NOT NULL AND status <> 'closed' AND is_deleted = 0 " +
            "AND (custom_domain_checked_at IS NULL OR custom_domain_checked_at <= ?) AND id > ? ORDER BY id LIMIT ?", [before, afterId, limit]);
        return rows.map((row: object) => Object.assign(new Organization(), row));
    }

    /** 2.1l.1: writes the branding columns in [fields] (null is a value: it clears the column). */
    async saveBranding(id: string, fields: Partial<Pick<Organization, typeof BRANDING_COLUMNS[number]>>): Promise<void> {
        // The column names come from this fixed list, never from the keys of [fields]: only the values go as parameters
        const names = BRANDING_COLUMNS.filter(name => Object.prototype.hasOwnProperty.call(fields, name));
        if (names.length === 0) return;
        const manager = await this.getEntityManager();
        const values = names.map(name => {
            const value = (fields as Record<string, unknown>)[name];
            return typeof value === "boolean" ? (value ? 1 : 0) : value;
        });
        const assignments = names.map(name => `${quoteIdentifier(name)} = ?`).join(", ");
        await manager.query(`UPDATE organizations SET ${assignments} WHERE id = ?`, [...values, id]);
    }

    /** 2.1l.1: every slug in use or retired since [since] (so a new company never takes one that waits). */
    async unavailableSlugs(since: Date): Promise<Set<string>> {
        const manager = await this.getEntityManager();
        const used: Array<{ slug: string }> = await manager.query("SELECT slug FROM organizations WHERE slug IS NOT NULL");
        const waiting: Array<{ slug: string }> = await manager.query("SELECT DISTINCT slug FROM organization_retired_slugs WHERE retired_at > ?", [since]);
        return new Set([...used, ...waiting].map(row => String(row.slug)));
    }

    /** 2.1l.1: when [slug] stops waiting for another company than [organizationId] (null: nothing holds it back). */
    async slugWaitsUntil(slug: string, organizationId: string, since: Date, waitDays: number): Promise<Date | null> {
        const manager = await this.getEntityManager();
        const rows: Array<{ retired_at: Date }> = await manager.query(
            "SELECT MAX(retired_at) AS retired_at FROM organization_retired_slugs WHERE slug = ? AND organization_id <> ? AND retired_at > ?", [slug, organizationId, since]);
        const last = rows[0]?.retired_at;
        return last ? new Date(new Date(last).getTime() + waitDays * 86_400_000) : null;
    }

    /** 2.1l.1: [organizationId] gave up [slug] now (another company waits before it takes it). */
    async retireSlug(slug: string, organizationId: string, now: Date): Promise<void> {
        const manager = await this.getEntityManager();
        await manager.query("INSERT INTO organization_retired_slugs (slug, organization_id, retired_at) VALUES (?, ?, ?)", [slug, organizationId, now]);
    }

    /** B7: how many active members the organization has (they lose access when it closes). */
    async countActiveMembers(id: string): Promise<number> {
        const manager = await this.getEntityManager();
        const rows = await manager.query(
            "SELECT COUNT(*) AS total FROM organization_members WHERE organization_id = ? AND status = 'active' AND is_deleted = 0", [id]);
        return Number(rows[0]?.total ?? 0);
    }
}

/** One support visit with the name (never the email) of who entered. */
export interface SupportVisitRow {
    visit: OrganizationSupportVisit;
    first_name: string | null;
    last_name: string | null;
}

/**
 * The support visits of the platform super admin to the companies. Not a tenant entity: a visit starts from outside the company, so
 * every query here names the organization (or the user, or the visit) itself.
 */
export class OrganizationSupportVisitRepository extends GenericRepository {

    constructor() {
        super(OrganizationSupportVisit);
    }

    /** Writes a new visit. */
    async insertVisit(visit: { id: string; organization_id: string; user_id: string; reason: string; mode: SupportMode; started_at: Date; ends_at: Date; session_id: string }): Promise<void> {
        const manager = await this.getEntityManager();
        await manager.query(
            "INSERT INTO organization_support_visits (id, organization_id, user_id, reason, mode, started_at, ends_at, ended_at, session_id) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)",
            [visit.id, visit.organization_id, visit.user_id, visit.reason, visit.mode, visit.started_at, visit.ends_at, visit.session_id]);
    }

    /** The visits of [userId] that were not ended yet, locked until the commit (a visit that lapsed by its time counts: it was never closed). */
    async lockOpenOf(userId: string): Promise<OrganizationSupportVisit[]> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT * FROM organization_support_visits WHERE user_id = ? AND ended_at IS NULL FOR UPDATE", [userId]);
        return rows.map((row: any) => Object.assign(new OrganizationSupportVisit(), row));
    }

    /** The visit [id], or null. */
    async findVisit(id: string): Promise<OrganizationSupportVisit | null> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT * FROM organization_support_visits WHERE id = ? LIMIT 1", [id]);
        return rows.length > 0 ? Object.assign(new OrganizationSupportVisit(), rows[0]) : null;
    }

    /** Marks the visit of the session [sessionId] as ended (nothing when it has none or it already ended). Answers its id, or null. */
    async endBySession(sessionId: string, now: Date): Promise<{ id: string; organization_id: string } | null> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT id, organization_id FROM organization_support_visits WHERE session_id = ? AND ended_at IS NULL LIMIT 1 FOR UPDATE", [sessionId]);
        if (rows.length === 0) return null;
        await manager.query("UPDATE organization_support_visits SET ended_at = ? WHERE id = ? AND ended_at IS NULL", [now, rows[0].id]);
        return { id: String(rows[0].id), organization_id: String(rows[0].organization_id) };
    }

    /** Marks the visits [ids] as ended. */
    async endVisits(ids: string[], now: Date): Promise<void> {
        if (ids.length === 0) return;
        const manager = await this.getEntityManager();
        await manager.query("UPDATE organization_support_visits SET ended_at = ? WHERE id IN (?) AND ended_at IS NULL", [now, ids]);
    }

    /** Marks every open visit to [organizationId] as ended and answers their ids (the company was suspended or closed). */
    async endOfOrganization(organizationId: string, now: Date): Promise<string[]> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT id FROM organization_support_visits WHERE organization_id = ? AND ended_at IS NULL FOR UPDATE", [organizationId]);
        const ids: string[] = rows.map((row: any) => String(row.id));
        await this.endVisits(ids, now);
        return ids;
    }

    /** One page of the visits to [organizationId], the newest first, with the name of who entered (one join, never a query per row). */
    async listOf(organizationId: string, page: number, size: number): Promise<{ rows: SupportVisitRow[]; total: number }> {
        const manager = await this.getEntityManager();
        const total = Number((await manager.query("SELECT COUNT(*) AS total FROM organization_support_visits WHERE organization_id = ?", [organizationId]))[0]?.total ?? 0);
        const rows = await manager.query(
            "SELECT v.*, u.first_name AS person_first_name, u.last_name AS person_last_name FROM organization_support_visits v " +
            "LEFT JOIN users u ON u.id = v.user_id AND u.is_deleted = 0 WHERE v.organization_id = ? ORDER BY v.started_at DESC, v.id DESC LIMIT ? OFFSET ?",
            [organizationId, size, (page - 1) * size]);
        return {
            total,
            rows: rows.map((row: any): SupportVisitRow => ({
                visit: Object.assign(new OrganizationSupportVisit(), row), first_name: row.person_first_name ?? null, last_name: row.person_last_name ?? null,
            })),
        };
    }
}

/** The person behind a membership (columns of users); all null when the account no longer exists. */
export interface MemberPerson {
    first_name: string | null;
    last_name: string | null;
    email: string | null;
}

/** A membership and its person. */
export interface MemberWithPerson {
    member: OrganizationMember;
    person: MemberPerson;
}

/** The members of the organizations (a tenant entity). */
export class OrganizationMemberRepository extends GenericRepository {

    constructor() {
        super(OrganizationMember);
    }

    /**
     * The query of the members of the organization of the context with the person of each one (ONE join, never a query per
     * row). A deleted account counts as no account (its columns are null). Alias of the members: "m"; of the person: "person".
     */
    private async withPeople(list: ListQuery): Promise<SelectQueryBuilder<OrganizationMember>> {
        await this.ready();
        const query = this.getRepository().createQueryBuilder("m").where("m.is_deleted = 0");
        const tenant = this.tenantWhere();
        if (tenant !== null) query.andWhere(tenant);
        // 2.1l.2: the people of the agency that owns a client workspace are not in its lists (the client never sees them)
        query.andWhere(hiddenAgencyPeopleSql("m"));
        ensureListJoin(query, "m", list, "person");
        return query
            .addSelect("person.first_name", "person_first_name")
            .addSelect("person.last_name", "person_last_name")
            .addSelect("person.email", "person_email");
    }

    private rowsOf(result: { entities: OrganizationMember[]; raw: any[] }): MemberWithPerson[] {
        return result.entities.map((member, index) => ({
            member,
            person: {
                first_name: result.raw[index]?.person_first_name ?? null,
                last_name: result.raw[index]?.person_last_name ?? null,
                email: result.raw[index]?.person_email ?? null,
            },
        }));
    }

    /**
     * One page of the members with their person: the search, the filters and the order of [list] (MEMBER_LIST) in the database.
     * Without a filter on status, the removed members are left out (they are the history: ?status=removed shows them).
     */
    async listWithPeople(list: ListQuery, page: number, size: number): Promise<{ rows: MemberWithPerson[]; total: number }> {
        const query = await this.withPeople(list);
        if (!list.conditions.some(condition => condition.column === "status")) query.andWhere("m.status <> 'removed'");
        applyListQuery(query, "m", list);
        // The same order for the same rows on every page
        query.addOrderBy("m.id", "ASC");
        const total = await query.getCount();
        const result = await query.offset((page - 1) * size).limit(size).getRawAndEntities();
        return { rows: this.rowsOf(result), total };
    }

    /** The member [id] of the organization of the context (any state) with its person, or null. */
    async findWithPerson(id: number): Promise<MemberWithPerson | null> {
        const list: ListQuery = { sort: null, q: null, search: [], joins: MEMBER_LIST.joins ?? {}, conditions: [], warnings: [] };
        const query = (await this.withPeople(list)).andWhere("m.id = :id", { id });
        return this.rowsOf(await query.limit(1).getRawAndEntities())[0] ?? null;
    }

    /** The membership of [userId] in the organization of the context (any state), or null. */
    async findOfUser(userId: string): Promise<OrganizationMember | null> {
        return (await this.findByOptions(false, false, { where: { user_id: userId } })) ?? null;
    }
}

/** One row of OrganizationInvitationRepository.pendingForEmail. */
export interface PendingInvitationRow {
    id: number;
    organization_id: string;
    organization_name: string;
    role_code: string;
    expires_at: Date;
    created_date: Date;
    inviter_first_name: string | null;
    inviter_last_name: string | null;
    inviter_email: string | null;
}

/** The invitations (a tenant entity). */
export class OrganizationInvitationRepository extends GenericRepository {

    constructor() {
        super(OrganizationInvitation);
    }

    /** The display names of the accounts [ids] (first and last name; null when the account is gone), in one query. */
    async namesOf(ids: Array<string | null>): Promise<Map<string, string | null>> {
        const wanted = [...new Set(ids.filter((id): id is string => typeof id === "string" && id !== ""))];
        const names = new Map<string, string | null>();
        if (wanted.length === 0) return names;
        const manager = await this.getEntityManager();
        const rows: Array<{ id: string; first_name: string | null; last_name: string | null }> = await manager.query(
            "SELECT id, first_name, last_name FROM users WHERE is_deleted = 0 AND id IN (?)", [wanted]);
        for (const row of rows) {
            const name = [row.first_name, row.last_name].filter(part => typeof part === "string" && part.trim() !== "").join(" ").trim();
            names.set(String(row.id), name !== "" ? name : null);
        }
        return names;
    }

    /**
     * The invitations waiting for [email] in ANY organization: pending, not expired, of an active organization where the
     * account [userId] is not a member (removed counts as not a member). Newest first, at most [limit].
     */
    async pendingForEmail(email: string, userId: string, limit: number = 50): Promise<PendingInvitationRow[]> {
        const manager = await this.getEntityManager();
        return manager.query(
            "SELECT i.id, i.organization_id, o.name AS organization_name, i.role_code, i.expires_at, i.created_date, " +
            "u.first_name AS inviter_first_name, u.last_name AS inviter_last_name, u.email AS inviter_email " +
            "FROM organization_invitations i " +
            "INNER JOIN organizations o ON o.id = i.organization_id AND o.status = 'active' AND o.is_deleted = 0 " +
            "LEFT JOIN users u ON u.id = i.invited_by " +
            "WHERE i.email = ? AND i.status = 'pending' AND i.expires_at > ? AND i.is_deleted = 0 " +
            "AND NOT EXISTS (SELECT 1 FROM organization_members m WHERE m.organization_id = i.organization_id AND m.user_id = ? " +
            "AND m.status <> 'removed' AND m.is_deleted = 0) " +
            "ORDER BY i.created_date DESC, i.id DESC LIMIT ?", [email, new Date(), userId, limit]);
    }

    /** How many invitations pendingForEmail() would list (no limit): the number /me/context shows. */
    async pendingCountForEmail(email: string, userId: string): Promise<number> {
        const manager = await this.getEntityManager();
        const rows = await manager.query(
            "SELECT COUNT(*) AS total FROM organization_invitations i " +
            "INNER JOIN organizations o ON o.id = i.organization_id AND o.status = 'active' AND o.is_deleted = 0 " +
            "WHERE i.email = ? AND i.status = 'pending' AND i.expires_at > ? AND i.is_deleted = 0 " +
            "AND NOT EXISTS (SELECT 1 FROM organization_members m WHERE m.organization_id = i.organization_id AND m.user_id = ? " +
            "AND m.status <> 'removed' AND m.is_deleted = 0)", [email, new Date(), userId]);
        return Number(rows[0]?.total ?? 0);
    }

    /** Whether [organizationId] has an invitation for [email] that can still be accepted. */
    async hasPending(organizationId: string, email: string): Promise<boolean> {
        const manager = await this.getEntityManager();
        const rows = await manager.query(
            "SELECT id FROM organization_invitations WHERE organization_id = ? AND email = ? AND status = 'pending' AND expires_at > ? AND is_deleted = 0 LIMIT 1",
            [organizationId, email, new Date()]);
        return rows.length > 0;
    }

    /** The invitation [id] of ANY organization, locked until the commit; or null. */
    async lockById(id: number): Promise<OrganizationInvitation | null> {
        const manager = await this.getEntityManager();
        const rows = await manager.query(
            "SELECT * FROM organization_invitations WHERE id = ? AND is_deleted = 0 LIMIT 1 FOR UPDATE", [id]);
        return rows.length > 0 ? Object.assign(new OrganizationInvitation(), rows[0]) : null;
    }

    /** The invitation of the token hash [tokenHash] in ANY organization, only to read it; or null. */
    async findByTokenHash(tokenHash: string): Promise<OrganizationInvitation | null> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT * FROM organization_invitations WHERE token_hash = ? AND is_deleted = 0 LIMIT 1", [tokenHash]);
        return rows.length > 0 ? Object.assign(new OrganizationInvitation(), rows[0]) : null;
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
