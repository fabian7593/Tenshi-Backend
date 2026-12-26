import ConfigManager from "@TenshiJS/config/ConfigManager";
import { randomUUID } from "crypto";
import { EntityManager } from "typeorm";
import { Organization } from "@TenshiJS/entity/Organization";
import { AgencyRuleScope } from "@TenshiJS/entity/OrganizationAgencyRule";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { fieldError } from "@TenshiJS/errors/FieldErrors";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { getPermissionService, RoleInfo } from "@TenshiJS/rbac/PermissionService";
import {
    RoleActor, RoleRuleError, assertCanGiveInOrganization, assertCanManageLevel, assertHoldsPermissionsOf, ownerRoleCode, permissionsHeldBy,
} from "@TenshiJS/rbac/RoleGuard";
import { runWithTenant } from "@TenshiJS/tenancy/TenantContext";
import { EnterableClient, agencyAccessOf, agencyEnabled, enterableClientsOf, isAgencyTeamOf, subAccountBilling } from "@TenshiJS/tenancy/AgencyAccess";
import { markSessionsEnded } from "@TenshiJS/utils/nodeCacheUtils";
import { getPlan, isPurchasable, planCatalog, planNameOf } from "@TenshiJS/billing/Plans";
import type { Language } from "@TenshiJS/i18n/Languages";
import { textIn } from "@TenshiJS/i18n/Translations";
import { ownerPlanOf } from "@TenshiJS/billing/OwnerPlan";
import { SEATS_METRIC, limitsWithSeats } from "@TenshiJS/billing/SeatPricing";
import { registerLiveUsage } from "@TenshiJS/billing/LiveUsage";
import { registerPlanFit } from "@TenshiJS/billing/PlanFit";
import { pauseWorkspace, reconcilePlanFit, resumeWorkspace } from "@TenshiJS/builtin/organization/services/PlanFitEnforcement";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { UserSessionService } from "@TenshiJS/builtin/auth/services/UserSessionService";
import { OrganizationMemberRepository, OrganizationRepository } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";
import { OrganizationRuleError, organizationRule } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";
import { OrganizationBrandingService } from "@TenshiJS/builtin/organization/services/OrganizationBranding";
import { planOf } from "@TenshiJS/builtin/organization/services/OrganizationSeats";
import { endAgencyTeamSessions } from "@TenshiJS/builtin/organization/services/AgencySessions";
import { organizationNumbers } from "@TenshiJS/builtin/organization/utils/OrganizationCounts";
import { assertCanOwnAnother } from "@TenshiJS/builtin/organization/services/OrganizationCreation";
import { releasePayers } from "@TenshiJS/payments/PayerChange";

/*
    The agency shape (2.1l.2, TENANCY.SUB_ACCOUNTS; spec 110 section 7): a company that is an AGENCY has CLIENT WORKSPACES. A workspace is a
    company of its own (its own tenant: members, roles, data, plan counters) whose parent_id is the agency. One level only: a workspace has
    no children and an agency is never a child.

    What lives here:
      - the workspaces: create (counted against the plan limit client_workspaces while the agency pays), list, overview;
      - the rules of the team access (agency role -> role in the workspaces, scope all or assigned) and the assignments (person -> workspace).
        Nothing is copied into organization_members: the role is worked out when the person enters (tenshi/tenancy/AgencyAccess.ts);
      - the transfer of a workspace to its client, and what the client decides afterwards (the agency stays as a collaborator, or leaves).

    Everything that takes access away ends the sessions of the people it reaches inside the workspaces (a token carries its role), so
    the revocation is immediate. The routes answer 404 sub_accounts_off while the switch is off, and 404 not_found when the company that
    calls is a client workspace (the agency routes do not exist for it).
*/

/** The metric of the plan that caps the client workspaces an agency may have while its subscription pays for them. */
export const CLIENT_WORKSPACES_METRIC = "client_workspaces";

/**
 * The ACTIVE client workspaces the agency [agencyId] still owns, whoever pays for them (a workspace that pays for itself is still
 * one more tenant): not handed over, not closed and, since 2.1p, not paused (a paused workspace does not count against the limit).
 */
export async function clientWorkspacesOf(manager: EntityManager, agencyId: string): Promise<number> {
    const [row] = await manager.query(
        "SELECT COUNT(*) AS n FROM organizations WHERE parent_id = ? AND transferred_at IS NULL AND status <> 'closed' AND paused_at IS NULL AND is_deleted = 0", [agencyId]);
    return Number(row?.n ?? 0);
}

// GET /me/usage shows the workspaces as they are now: the same count the limit checks, not a counter of what was consumed
registerLiveUsage(CLIENT_WORKSPACES_METRIC, async (agencyId) => clientWorkspacesOf((await Database.getInstance()).manager, agencyId));

// 2.1p: the plan fit reads the same count while the agency shape is on (a plan without the limit allows none: it is opt-in)
registerPlanFit({
    metric: CLIENT_WORKSPACES_METRIC, missing: 0,
    count: async (agencyId) => (agencyEnabled() ? { used: await clientWorkspacesOf((await Database.getInstance()).manager, agencyId) } : null),
});

/** The numbers of a refusal for the limit of client workspaces. */
export interface ClientLimitInfo {
    limit: number;
    used: number;
    plan: string | null;
    upgrade_available: boolean;
}

/** The plan of the agency has no free client workspace (402, see OrganizationErrorRules). */
export class ClientLimitError extends OrganizationRuleError {
    constructor(message: string, public readonly info: ClientLimitInfo) {
        super("client_workspaces_limit", message);
    }
}

const notFound = () => new OrganizationRuleError("not_found", "The organization does not exist");

/** A client workspace in a list. */
export interface ClientView {
    id: string;
    name: string;
    status: string;
    slug: string | null;
    /** The agency handed the workspace over to its client */
    transferred: boolean;
    /** The role the client left to the agency after the transfer (null: none yet) */
    collaborator_role: string | null;
    /** 2.1p: paused (nobody enters, it does not count against client_workspaces, its data stays) */
    paused: boolean;
    /** "plan_limit" (the plan of the agency shrank: it comes back by itself when the plan grows) or "manual"; null when not paused */
    paused_reason: string | null;
    created_date: string;
}

/** A rule as the routes answer it. */
export interface RuleView {
    agency_role: string;
    client_role: string;
    scope: AgencyRuleScope;
    updated_by: string | null;
    updated_date: string;
}

/** An assignment as the routes answer it. */
export interface AssignmentView {
    user_id: string;
    first_name: string | null;
    last_name: string | null;
    email: string | null;
    assigned_by: string | null;
    created_date: string;
}

/** A person of a client who can receive the workspace, as the route answers it. */
export interface PossibleOwnerView {
    user_id: string;
    first_name: string | null;
    last_name: string | null;
    email: string;
}

/** A row of the overview of the workspaces of an agency. */
export interface OverviewItem {
    id: string;
    name: string;
    status: string;
    transferred: boolean;
    /** The agency pays for it (billing "parent" and not handed over) */
    covered_by_agency: boolean;
    members: { used: number; limit: number | null };
    plan: { code: string | null; name: string | null };
    /** The own subscription of the workspace (null when the agency covers it or it has none) */
    subscription_status: string | null;
    /** 2.1p: paused, and why ("plan_limit" or "manual") */
    paused: boolean;
    paused_reason: string | null;
    created_date: string;
}

/** The totals of the overview, over every workspace of the agency (not only the page). */
export interface OverviewTotals {
    clients: number;
    /** active (only the ones that work), paused, suspended and closed: each workspace is in one of them */
    by_status: Record<string, number>;
    /** 2.1p: how many of them are paused (the same number as by_status.paused) */
    paused: number;
    members: number;
    by_plan: Array<{ plan_code: string | null; plan_name: string | null; count: number }>;
}

/** What the client sees of the agency after a transfer. */
export interface AgencyAccessView {
    agency_name: string;
    /** pending: the agency has no access until the client decides; collaborator: it stays with collaborator_role */
    state: "pending" | "collaborator";
    collaborator_role: string | null;
    transferred_at: string;
}

const isoOf = (value: unknown): string => new Date(value as any).toISOString();

export class AgencyService {

    constructor(private readonly organizations: OrganizationRepository = new OrganizationRepository(),
                private readonly members: OrganizationMemberRepository = new OrganizationMemberRepository(),
                private readonly sessions: UserSessionService = new UserSessionService()) {}

    private async db(): Promise<EntityManager> {
        return (await Database.getInstance()).manager;
    }

    /** The switch is on, or 404 sub_accounts_off. */
    private assertEnabled(): void {
        if (!agencyEnabled()) {
            throw new OrganizationRuleError("sub_accounts_off", "The agency shape is turned off (TENANCY.SUB_ACCOUNTS)");
        }
    }

    /**
     * The agency [id]: the company is not a client workspace itself (a workspace answers 404 not_found: the agency routes do not exist
     * for it). [write]: it must also be active (a suspended or closed one cannot make changes).
     */
    private async agencyRow(manager: EntityManager | null, id: string, write: boolean): Promise<{ id: string; name: string; status: string }> {
        this.assertEnabled();
        const rows: any[] = await (manager ?? (await this.db())).query(
            "SELECT id, name, status, parent_id FROM organizations WHERE id = ? AND is_deleted = 0 LIMIT 1", [id]);
        const row = rows[0];
        if (!row || row.parent_id !== null) throw notFound();
        if (write && row.status === "closed") throw organizationRule("organization_closed", ConstMessagesJson.ORGANIZATION_IS_CLOSED);
        if (write && row.status === "suspended") throw organizationRule("organization_suspended", ConstMessagesJson.ORGANIZATION_IS_SUSPENDED);
        return { id: String(row.id), name: String(row.name), status: String(row.status) };
    }

    /** The workspace [clientId] of the agency [agencyId] (never one of another agency, never a company that is not a workspace). */
    private async childRow(manager: EntityManager | null, agencyId: string, clientId: string): Promise<any> {
        const rows: any[] = await (manager ?? (await this.db())).query(
            "SELECT id, name, status, slug, parent_id, transferred_at, collaborator_role, paused_at, paused_reason, created_date FROM organizations WHERE id = ? AND parent_id = ? AND is_deleted = 0 LIMIT 1",
            [clientId, agencyId]);
        if (rows.length === 0) throw notFound();
        return rows[0];
    }

    private viewOf(row: any): ClientView {
        return {
            id: String(row.id), name: String(row.name), status: String(row.status), slug: row.slug ?? null,
            transferred: row.transferred_at !== null && row.transferred_at !== undefined,
            collaborator_role: row.collaborator_role ?? null,
            paused: row.paused_at !== null && row.paused_at !== undefined, paused_reason: row.paused_reason ?? null,
            created_date: isoOf(row.created_date),
        };
    }

    //*************************************** */
    //   Workspaces
    //*************************************** */

    /**
     * Whether the agency [agencyId] may make one more workspace. With the module billing on, in BOTH billing modes: the plan limit
     * client_workspaces (a plan WITHOUT it allows none: this is opt-in, unlike the members) against the workspaces it still owns (not handed
     * over, not closed). Without billing: TENANCY.MAX_CLIENT_WORKSPACES (0 = no limit). Call it inside the transaction, with the row of the
     * agency locked.
     */
    private async assertClientWorkspaceFree(manager: EntityManager, agencyId: string): Promise<void> {
        const used = await clientWorkspacesOf(manager, agencyId);
        if (!isModuleActive("billing")) {
            const cap = ConfigManager.getInstance().getConfig().TENANCY.MAX_CLIENT_WORKSPACES;
            if (cap > 0 && used >= cap) {
                throw new ClientLimitError(`The agency has ${used} client workspaces and the most allowed is ${cap} (TENANCY.MAX_CLIENT_WORKSPACES)`,
                    { limit: cap, used, plan: null, upgrade_available: false });
            }
            return;
        }
        const plan = await planOf(agencyId);
        const limit = (await getPlan(plan))?.limits[CLIENT_WORKSPACES_METRIC] ?? 0;
        if (used < limit) return;
        const better = (await planCatalog()).plans.some(other => other.code !== plan && isPurchasable(other) && (other.limits[CLIENT_WORKSPACES_METRIC] ?? 0) > limit);
        throw new ClientLimitError(
            `The plan "${plan ?? ""}" allows ${limit} client workspaces and the agency has ${used}: move to a plan with more client workspaces, or hand a workspace over to its client`,
            { limit, used, plan, upgrade_available: better });
    }

    /** POST /organization/clients: a new client workspace of the agency [agencyId]. It starts with no members: the rules decide who enters. */
    async createClient(agencyId: string, name: string, context: EventContext): Promise<ClientView> {
        await this.agencyRow(null, agencyId, true);
        const id = randomUUID();
        const slug = await new OrganizationBrandingService(this.organizations).newSlugFor(id, name);
        await withTransaction(async (manager) => {
            // The row of the agency is locked: two creations at the same moment are done one after the other, so the limit cannot be passed
            const locked: any[] = await manager.query("SELECT id, status, parent_id FROM organizations WHERE id = ? AND is_deleted = 0 FOR UPDATE", [agencyId]);
            if (locked.length === 0 || locked[0].parent_id !== null) throw notFound();
            if (locked[0].status !== "active") throw organizationRule("organization_suspended", ConstMessagesJson.ORGANIZATION_IS_SUSPENDED);
            await this.assertClientWorkspaceFree(manager, agencyId);
            await this.organizations.add(Object.assign(new Organization(), { id, name, slug, status: "active", created_by: null, parent_id: agencyId, billing_mode: subAccountBilling() }));
            await eventBus.publish("organization.client_created", { organizationId: id, agencyId, name, context });
            await this.addDefaultOwnerRule(manager, agencyId, id, context);
        });
        return this.viewOf(await this.childRow(null, agencyId, id));
    }

    /**
     * A5 (2.1p): the first workspace of an agency with no rule gets the rule of the owner role, so the owners enter what they just made:
     * owner role -> ROLES.ADMIN_ROLE (the admin of a company, when it may be given in companies) in every workspace. Only with
     * TENANCY.AGENCY_OWNER_ACCESS "all"; "none" writes nothing. An agency that has (or had) any rule, or other workspaces, is never touched.
     * The rule is the system's (updated_by null), audited with via "system_default". The standard of the agency platforms (GoHighLevel).
     */
    private async addDefaultOwnerRule(manager: EntityManager, agencyId: string, clientId: string, context: EventContext): Promise<void> {
        const config = ConfigManager.getInstance().getConfig();
        if (config.TENANCY.AGENCY_OWNER_ACCESS !== "all") return;
        const [others] = await manager.query("SELECT COUNT(*) AS n FROM organizations WHERE parent_id = ? AND id <> ?", [agencyId, clientId]);
        const [rules] = await manager.query("SELECT COUNT(*) AS n FROM organization_agency_rules WHERE agency_id = ?", [agencyId]);
        if (Number(others?.n ?? 0) > 0 || Number(rules?.n ?? 0) > 0) return;
        const admin = await getPermissionService().roleOf(config.ROLES.ADMIN_ROLE, null);
        if (admin === null || admin.isOrgAssignable !== true || admin.systemKey === "owner" || admin.systemKey === "super_admin") return;
        const ownerRole = ownerRoleCode();
        const now = new Date();
        await manager.query(
            "INSERT INTO organization_agency_rules (agency_id, agency_role_code, client_role_code, scope, updated_by, is_deleted, created_date, updated_date) VALUES (?, ?, ?, 'all', NULL, 0, ?, ?)",
            [agencyId, ownerRole, admin.code, now, now]);
        await eventBus.publish("organization.agency_rule_changed",
            { organizationId: agencyId, agencyRole: ownerRole, clientRole: admin.code, scope: "all", action: "set", via: "system_default", context });
    }

    /** GET /organization/clients: the workspaces of the agency, by name. */
    async listClients(agencyId: string, page: number, size: number): Promise<{ rows: ClientView[]; total: number }> {
        await this.agencyRow(null, agencyId, false);
        const manager = await this.db();
        const [count] = await manager.query("SELECT COUNT(*) AS n FROM organizations WHERE parent_id = ? AND is_deleted = 0", [agencyId]);
        const rows: any[] = await manager.query(
            "SELECT id, name, status, slug, transferred_at, collaborator_role, paused_at, paused_reason, created_date FROM organizations WHERE parent_id = ? AND is_deleted = 0 ORDER BY name, id LIMIT ? OFFSET ?",
            [agencyId, size, (page - 1) * size]);
        return { rows: rows.map(row => this.viewOf(row)), total: Number(count?.n ?? 0) };
    }

    /**
     * GET /organization/clients/overview: the workspaces of the agency with their grouped numbers (members, state, plan, subscription), and
     * the totals over all of them (the plans named in [language]). Read only, and only the children of THIS agency: nothing of another agency, nothing of the agency itself.
     */
    async overview(agencyId: string, page: number, size: number, language: Language): Promise<{ totals: OverviewTotals; items: OverviewItem[]; total: number }> {
        await this.agencyRow(null, agencyId, false);
        const manager = await this.db();
        const billing = isModuleActive("billing");
        // Its plan and its seats (2.1r): the ones of every workspace it pays for
        const ownPlan = billing ? await ownerPlanOf(agencyId) : null;
        const agencyPlan = ownPlan?.code ?? null;

        // Each workspace counts once: "active" is only the ones that work (the stored status of a paused one is active too)
        const byStatus: Record<string, number> = { active: 0, paused: 0, suspended: 0, closed: 0 };
        for (const row of await manager.query(
            "SELECT CASE WHEN status = 'active' AND paused_at IS NOT NULL THEN 'paused' ELSE status END AS state, COUNT(*) AS n " +
            "FROM organizations WHERE parent_id = ? AND is_deleted = 0 GROUP BY state", [agencyId])) {
            byStatus[String(row.state)] = Number(row.n);
        }
        const [members] = await manager.query(
            "SELECT COUNT(*) AS n FROM organization_members m INNER JOIN organizations c ON c.id = m.organization_id " +
            "WHERE c.parent_id = ? AND c.is_deleted = 0 AND m.status = 'active' AND m.is_deleted = 0", [agencyId]);
        const all: Array<{ id: string; transferred_at: unknown; billing_mode: string | null }> = await manager.query(
            "SELECT id, transferred_at, billing_mode FROM organizations WHERE parent_id = ? AND is_deleted = 0 ORDER BY id", [agencyId]);

        // The plan of each workspace: the one of the agency while it pays for it, else its own (grouped queries, 500 workspaces at a time)
        const plans = new Map<string | null, number>();
        for (let from = 0; from < all.length; from += 500) {
            const chunk = all.slice(from, from + 500);
            const numbers = billing ? await organizationNumbers(chunk.map(row => String(row.id))) : new Map();
            for (const row of chunk) {
                const covered = row.billing_mode === "parent" && (row.transferred_at === null || row.transferred_at === undefined);
                const code: string | null = !billing ? null : covered ? agencyPlan : (numbers.get(String(row.id))?.plan_code ?? null);
                plans.set(code, (plans.get(code) ?? 0) + 1);
            }
        }

        const rows: any[] = await manager.query(
            "SELECT id, name, status, transferred_at, billing_mode, paused_at, paused_reason, created_date FROM organizations WHERE parent_id = ? AND is_deleted = 0 ORDER BY name, id LIMIT ? OFFSET ?",
            [agencyId, size, (page - 1) * size]);
        const numbers = await organizationNumbers(rows.map(row => String(row.id)));
        const items: OverviewItem[] = [];
        for (const row of rows) {
            const own = numbers.get(String(row.id));
            const covered = row.billing_mode === "parent" && (row.transferred_at === null || row.transferred_at === undefined);
            const code: string | null = !billing ? null : covered ? agencyPlan : (own?.plan_code ?? null);
            const plan = billing ? await getPlan(code) : null;
            items.push({
                id: String(row.id), name: String(row.name), status: String(row.status), transferred: !(row.transferred_at === null || row.transferred_at === undefined),
                covered_by_agency: billing && covered,
                members: { used: own?.members_count ?? 0, limit: limitsWithSeats(plan?.limits ?? {}, covered ? ownPlan?.quantity : own?.seats)[SEATS_METRIC] ?? null },
                plan: { code, name: plan ? textIn(plan, language).name : null },
                subscription_status: covered ? null : (own?.subscription_status ?? null),
                paused: row.paused_at !== null && row.paused_at !== undefined, paused_reason: row.paused_reason ?? null,
                created_date: isoOf(row.created_date),
            });
        }
        // The name of each plan travels with its code: the screens show the name, never the code
        const byPlan = await Promise.all([...plans.entries()].map(async ([plan_code, count]) =>
            ({ plan_code, plan_name: await planNameOf(plan_code, language), count })));
        return {
            total: all.length, items,
            totals: {
                clients: all.length, by_status: byStatus, paused: byStatus.paused,
                members: Number(members?.n ?? 0),
                by_plan: byPlan.sort((a, b) => b.count - a.count),
            },
        };
    }

    /** GET /me/client_workspaces: the workspaces [userId] may enter through their agencies. */
    myClients(userId: string, page: number, size: number): Promise<{ rows: EnterableClient[]; total: number }> {
        this.assertEnabled();
        return enterableClientsOf(userId, page, size);
    }

    //*************************************** */
    //   The rules of the team access
    //*************************************** */

    /** GET /organization/agency_rules: the rules of the agency. */
    async listRules(agencyId: string): Promise<RuleView[]> {
        await this.agencyRow(null, agencyId, false);
        const rows: any[] = await (await this.db()).query(
            "SELECT agency_role_code, client_role_code, scope, updated_by, updated_date FROM organization_agency_rules WHERE agency_id = ? AND is_deleted = 0 ORDER BY agency_role_code",
            [agencyId]);
        return rows.map(row => ({
            agency_role: String(row.agency_role_code), client_role: String(row.client_role_code), scope: row.scope === "all" ? "all" : "assigned",
            updated_by: row.updated_by ?? null, updated_date: isoOf(row.updated_date),
        }));
    }

    /**
     * The anti-escalation of a rule (the same ladder as the members): the agency role the rule is for is below the level of the actor (the
     * owner may also write the rule of the owner role: they need it to enter), the role it gives is a role the companies may give, never
     * the owner, below the actor, with no permission the actor lacks, and a rule for every workspace needs the actor to reach every workspace.
     */
    private async assertCanWriteRule(actor: RoleActor, agencyId: string, agencyRole: string, clientRole: string, scope: AgencyRuleScope): Promise<void> {
        const permissions = getPermissionService();
        const ownerRole = ownerRoleCode();
        const source = await permissions.roleOf(agencyRole, agencyId);
        if (source === null || source.systemKey === "super_admin") throw new RoleRuleError("unknown_role", "agency_role is not a role of this agency");
        if (!actor.isSuperAdmin && !(actor.roleCode === ownerRole && agencyRole === ownerRole)) assertCanManageLevel(actor, source.level, "user");

        const target: RoleInfo | null = await permissions.roleOf(clientRole, null);
        if (target === null) throw new RoleRuleError("unknown_role", "client_role is not a role of GET /roles");
        if (target.code === ownerRole || target.systemKey === "owner" || target.systemKey === "super_admin") {
            throw new RoleRuleError("forbidden_level", "A rule never gives the owner role of a workspace");
        }
        assertCanGiveInOrganization(actor, target);
        if (!actor.isSuperAdmin && target.level >= actor.level) throw new RoleRuleError("forbidden_level", "You can only give roles of a level lower than yours");
        const held = await permissionsHeldBy(actor, permissions);
        assertHoldsPermissionsOf(actor, target, held);
        if (scope === "all" && !actor.isSuperAdmin && held.get(ORGANIZATION_PERMISSIONS.CLIENT_MANAGE) !== "all") {
            throw new RoleRuleError("scope_not_held", "A rule for every client workspace needs you to reach every client workspace");
        }
    }

    /** The people of the agency with the role [agencyRole] (every state but removed). */
    private async peopleWithRole(manager: EntityManager, agencyId: string, agencyRole: string): Promise<string[]> {
        const rows: Array<{ user_id: string }> = await manager.query(
            "SELECT user_id FROM organization_members WHERE organization_id = ? AND role_code = ? AND status <> 'removed' AND is_deleted = 0", [agencyId, agencyRole]);
        return rows.map(row => String(row.user_id));
    }

    /** PUT /organization/agency_rules: sets the rule of an agency role. The sessions of the people with that role inside the workspaces end. */
    async setRule(actor: RoleActor, agencyId: string, input: { agencyRole: string; clientRole: string; scope: AgencyRuleScope }, context: EventContext): Promise<RuleView[]> {
        await this.agencyRow(null, agencyId, true);
        await this.assertCanWriteRule(actor, agencyId, input.agencyRole, input.clientRole, input.scope);
        const ended = await withTransaction(async (manager) => {
            const now = new Date();
            await manager.query(
                "INSERT INTO organization_agency_rules (agency_id, agency_role_code, client_role_code, scope, updated_by, is_deleted, created_date, updated_date) VALUES (?, ?, ?, ?, ?, 0, ?, ?) " +
                "ON DUPLICATE KEY UPDATE client_role_code = VALUES(client_role_code), scope = VALUES(scope), updated_by = VALUES(updated_by), is_deleted = 0, updated_date = VALUES(updated_date)",
                [agencyId, input.agencyRole, input.clientRole, input.scope, actor.userId, now, now]);
            const sessions: string[] = [];
            for (const userId of await this.peopleWithRole(manager, agencyId, input.agencyRole)) {
                sessions.push(...await endAgencyTeamSessions(this.sessions, agencyId, userId, "organization_role_changed", actor.userId));
            }
            await eventBus.publish("organization.agency_rule_changed",
                { organizationId: agencyId, agencyRole: input.agencyRole, clientRole: input.clientRole, scope: input.scope, action: "set", context });
            return sessions;
        });
        await markSessionsEnded(ended);
        return this.listRules(agencyId);
    }

    /** DELETE /organization/agency_rules?agency_role=: removes the rule; the people it covered lose the access at once. */
    async removeRule(actor: RoleActor, agencyId: string, agencyRole: string, context: EventContext): Promise<RuleView[]> {
        await this.agencyRow(null, agencyId, true);
        const permissions = getPermissionService();
        const source = await permissions.roleOf(agencyRole, agencyId);
        if (source !== null && !actor.isSuperAdmin && !(actor.roleCode === ownerRoleCode() && agencyRole === ownerRoleCode())) {
            assertCanManageLevel(actor, source.level, "user");
        }
        const ended = await withTransaction(async (manager) => {
            const found: any[] = await manager.query(
                "SELECT id FROM organization_agency_rules WHERE agency_id = ? AND agency_role_code = ? AND is_deleted = 0 LIMIT 1 FOR UPDATE", [agencyId, agencyRole]);
            if (found.length === 0) throw notFound();
            await manager.query("UPDATE organization_agency_rules SET is_deleted = 1, updated_by = ?, updated_date = ? WHERE id = ?", [actor.userId, new Date(), found[0].id]);
            const sessions: string[] = [];
            for (const userId of await this.peopleWithRole(manager, agencyId, agencyRole)) {
                sessions.push(...await endAgencyTeamSessions(this.sessions, agencyId, userId, "organization_role_changed", actor.userId));
            }
            await eventBus.publish("organization.agency_rule_changed",
                { organizationId: agencyId, agencyRole, clientRole: null, scope: null, action: "removed", context });
            return sessions;
        });
        await markSessionsEnded(ended);
        return this.listRules(agencyId);
    }

    //*************************************** */
    //   Assignments
    //*************************************** */

    /** GET /organization/clients/:id/assignments: the people assigned to the workspace [clientId], by name. */
    async listAssignments(agencyId: string, clientId: string, page: number, size: number): Promise<{ rows: AssignmentView[]; total: number }> {
        await this.agencyRow(null, agencyId, false);
        await this.childRow(null, agencyId, clientId);
        const manager = await this.db();
        const [count] = await manager.query(
            "SELECT COUNT(*) AS n FROM organization_client_assignments WHERE agency_id = ? AND client_id = ? AND is_deleted = 0", [agencyId, clientId]);
        const rows: any[] = await manager.query(
            "SELECT x.user_id, x.assigned_by, x.created_date, u.first_name, u.last_name, u.email FROM organization_client_assignments x " +
            "LEFT JOIN users u ON u.id = x.user_id WHERE x.agency_id = ? AND x.client_id = ? AND x.is_deleted = 0 ORDER BY u.first_name, u.last_name, x.id LIMIT ? OFFSET ?",
            [agencyId, clientId, size, (page - 1) * size]);
        return {
            total: Number(count?.n ?? 0),
            rows: rows.map(row => ({
                user_id: String(row.user_id), first_name: row.first_name ?? null, last_name: row.last_name ?? null, email: row.email ?? null,
                assigned_by: row.assigned_by ?? null, created_date: isoOf(row.created_date),
            })),
        };
    }

    /**
     * POST /organization/clients/:id/assignments { user_id }: assigns a person of the agency to the workspace. The person must be an active
     * member of the agency below the level of the actor (nobody assigns themselves), and the actor must be able to enter the workspace
     * (the owner, or a rule that reaches it): nobody gives access to a workspace they cannot enter.
     */
    async assign(actor: RoleActor, agencyId: string, clientId: string, userId: string, context: EventContext): Promise<void> {
        await this.agencyRow(null, agencyId, true);
        await this.childRow(null, agencyId, clientId);
        if (userId === actor.userId) throw new RoleRuleError("self_change", "Nobody assigns themselves to a client workspace");
        const permissions = getPermissionService();
        if (!actor.isSuperAdmin && actor.roleCode !== ownerRoleCode() && (await agencyAccessOf(actor.userId, clientId)) === null) {
            throw notFound();
        }
        await withTransaction(async (manager) => {
            const member: any[] = await manager.query(
                "SELECT role_code FROM organization_members WHERE organization_id = ? AND user_id = ? AND status = 'active' AND is_deleted = 0 LIMIT 1", [agencyId, userId]);
            if (member.length === 0) throw new OrganizationRuleError("not_found", "That person is not an active member of the agency");
            assertCanManageLevel(actor, await permissions.levelOf(String(member[0].role_code), agencyId), "user");
            const now = new Date();
            await manager.query(
                "INSERT INTO organization_client_assignments (agency_id, client_id, user_id, assigned_by, is_deleted, created_date, updated_date) VALUES (?, ?, ?, ?, 0, ?, ?) " +
                "ON DUPLICATE KEY UPDATE assigned_by = VALUES(assigned_by), is_deleted = 0, updated_date = VALUES(updated_date)",
                [agencyId, clientId, userId, actor.userId, now, now]);
            await eventBus.publish("organization.client_assignment_changed", { organizationId: agencyId, clientId, userId, action: "assigned", context });
        });
    }

    /** DELETE /organization/clients/:id/assignments { user_id }: the assignment goes and the person's sessions in the workspace end. */
    async unassign(actor: RoleActor, agencyId: string, clientId: string, userId: string, context: EventContext): Promise<void> {
        await this.agencyRow(null, agencyId, true);
        await this.childRow(null, agencyId, clientId);
        const permissions = getPermissionService();
        const ended = await withTransaction(async (manager) => {
            const found: any[] = await manager.query(
                "SELECT id FROM organization_client_assignments WHERE agency_id = ? AND client_id = ? AND user_id = ? AND is_deleted = 0 LIMIT 1 FOR UPDATE", [agencyId, clientId, userId]);
            if (found.length === 0) throw notFound();
            const member: any[] = await manager.query(
                "SELECT role_code FROM organization_members WHERE organization_id = ? AND user_id = ? AND is_deleted = 0 LIMIT 1", [agencyId, userId]);
            if (member.length > 0 && userId !== actor.userId) {
                assertCanManageLevel(actor, await permissions.levelOf(String(member[0].role_code), agencyId), "user");
            }
            await manager.query("UPDATE organization_client_assignments SET is_deleted = 1, updated_date = ? WHERE id = ?", [new Date(), found[0].id]);
            const sessions = await endAgencyTeamSessions(this.sessions, agencyId, userId, "organization_role_changed", actor.userId, clientId);
            await eventBus.publish("organization.client_assignment_changed", { organizationId: agencyId, clientId, userId, action: "unassigned", context });
            return sessions;
        });
        await markSessionsEnded(ended);
    }

    //*************************************** */
    //   Pause and resume (2.1p)
    //*************************************** */

    /** The workspace [clientId] may be paused or resumed by the actor: the owner, the super admin, or someone a rule lets into it. */
    private async assertCanReach(actor: RoleActor, clientId: string): Promise<void> {
        if (!actor.isSuperAdmin && actor.roleCode !== ownerRoleCode() && (await agencyAccessOf(actor.userId, clientId)) === null) throw notFound();
    }

    /**
     * POST /organization/clients/:id/pause: the agency pauses one of its workspaces by hand (paused_reason "manual"): nobody enters it,
     * every session inside ends, it does not count against client_workspaces and its data stays. A manual pause never ends by itself.
     * A workspace handed over or closed cannot be paused; one paused already answers 409 workspace_paused.
     */
    async pause(actor: RoleActor, agencyId: string, clientId: string, context: EventContext): Promise<ClientView> {
        await this.agencyRow(null, agencyId, true);
        await this.childRow(null, agencyId, clientId);
        await this.assertCanReach(actor, clientId);
        const ended = await withTransaction(async (manager) => {
            const locked: any[] = await manager.query(
                "SELECT id, status, transferred_at, paused_at FROM organizations WHERE id = ? AND parent_id = ? AND is_deleted = 0 LIMIT 1 FOR UPDATE", [clientId, agencyId]);
            if (locked.length === 0) throw notFound();
            if (locked[0].transferred_at !== null && locked[0].transferred_at !== undefined) {
                throw new OrganizationRuleError("client_already_transferred", "This workspace was handed over already");
            }
            if (locked[0].status === "closed") throw organizationRule("organization_closed", ConstMessagesJson.ORGANIZATION_IS_CLOSED);
            if (locked[0].paused_at !== null && locked[0].paused_at !== undefined) throw organizationRule("workspace_paused", ConstMessagesJson.WORKSPACE_PAUSED);
            return pauseWorkspace(manager, this.sessions, agencyId, clientId, "manual", actor.userId, context);
        });
        await markSessionsEnded(ended);
        return this.viewOf(await this.childRow(null, agencyId, clientId));
    }

    /**
     * POST /organization/clients/:id/resume: a paused workspace (by hand or by the plan) is active again, when the plan of the agency has a
     * free client workspace (402 client_workspaces_limit otherwise: pause another one first, or move to a bigger plan). Its members are then
     * fitted to the plan like any company (reconcilePlanFit). One that is not paused answers 409 workspace_not_paused.
     */
    async resume(actor: RoleActor, agencyId: string, clientId: string, context: EventContext): Promise<ClientView> {
        await this.agencyRow(null, agencyId, true);
        await this.childRow(null, agencyId, clientId);
        await this.assertCanReach(actor, clientId);
        await withTransaction(async (manager) => {
            // The agency first, like the creation of a workspace: the limit is read while nobody else adds or resumes one
            await manager.query("SELECT id FROM organizations WHERE id = ? AND is_deleted = 0 FOR UPDATE", [agencyId]);
            const locked: any[] = await manager.query(
                "SELECT id, paused_at FROM organizations WHERE id = ? AND parent_id = ? AND is_deleted = 0 LIMIT 1 FOR UPDATE", [clientId, agencyId]);
            if (locked.length === 0) throw notFound();
            if (locked[0].paused_at === null || locked[0].paused_at === undefined) throw organizationRule("workspace_not_paused", ConstMessagesJson.WORKSPACE_NOT_PAUSED);
            await this.assertClientWorkspaceFree(manager, agencyId);
            await resumeWorkspace(manager, agencyId, clientId, "manual", context);
        });
        await reconcilePlanFit(clientId, { context });
        return this.viewOf(await this.childRow(null, agencyId, clientId));
    }

    //*************************************** */
    //   Transfer and the decision of the client
    //*************************************** */

    /**
     * GET /organization/clients/:id/possible_owners: the people the workspace [clientId] can be handed over to, by name, so the screen offers a
     * list instead of asking for an email. The same rule as transfer(): an active direct member with an active account who is not a person of
     * the agency. Whoever can be here was invited by the agency, so it says nothing the agency does not know.
     */
    async possibleOwners(agencyId: string, clientId: string, page: number, size: number): Promise<{ rows: PossibleOwnerView[]; total: number }> {
        await this.agencyRow(null, agencyId, false);
        const client = await this.childRow(null, agencyId, clientId);
        // After the transfer the people of the workspace are not the agency's to see
        if (client.transferred_at !== null && client.transferred_at !== undefined) {
            throw new OrganizationRuleError("client_already_transferred", "This workspace was handed over already");
        }
        const manager = await this.db();
        const from = "FROM organization_members m INNER JOIN users u ON u.id = m.user_id AND u.is_deleted = 0 AND u.account_status = 'active' " +
            "WHERE m.organization_id = ? AND m.status = 'active' AND m.is_deleted = 0 AND NOT EXISTS (SELECT 1 FROM organization_members a " +
            "WHERE a.organization_id = ? AND a.user_id = m.user_id AND a.status <> 'removed' AND a.is_deleted = 0)";
        const [count] = await manager.query(`SELECT COUNT(*) AS n ${from}`, [clientId, agencyId]);
        const rows: any[] = await manager.query(
            `SELECT u.id, u.first_name, u.last_name, u.email ${from} ORDER BY u.first_name, u.last_name, u.id LIMIT ? OFFSET ?`,
            [clientId, agencyId, size, (page - 1) * size]);
        return {
            total: Number(count?.n ?? 0),
            rows: rows.map(row => ({ user_id: String(row.id), first_name: row.first_name ?? null, last_name: row.last_name ?? null, email: String(row.email) })),
        };
    }

    /**
     * POST /organization/clients/:id/transfer { email | user_id, confirm }: the agency hands the workspace over to a person of its client, who
     * becomes its OWNER. The person must already be an ACTIVE DIRECT MEMBER of the workspace (invited and accepted: nobody becomes an owner
     * without having accepted anything, and the agency does not need to know an id), with an active account and not of the agency (400
     * agency_member). A person who is not a member and an email without an account get the same 400 not_a_member: it never says which accounts
     * exist. Their membership becomes the owner's (no row is made). [confirm] must be the exact name of the workspace (written confirmation).
     * The new owner counts one more company against TENANCY.MAX_OWNED_ORGANIZATIONS (409 organization_limit). Nothing is deleted. The agency
     * has no access until the new owner decides (PUT or DELETE /organization/agency_access): its team's sessions in the workspace end now.
     * From now the workspace pays for itself (the subscription of the agency no longer covers it), does not count against the plan limit and
     * no longer inherits the brand. A paused workspace can be handed over: the transfer resumes it (2.1p). A card that somebody of the agency
     * saved in the workspace is taken out and never charged again (tenshi/payments/PayerChange.ts).
     */
    async transfer(actor: RoleActor, agencyId: string, clientId: string, input: { userId: string | null; email: string | null; confirm: string }, context: EventContext): Promise<ClientView> {
        await this.agencyRow(null, agencyId, true);
        const current = await this.childRow(null, agencyId, clientId);
        if (current.transferred_at !== null && current.transferred_at !== undefined) {
            throw new OrganizationRuleError("client_already_transferred", "This workspace was handed over already");
        }
        if (current.status === "closed") throw organizationRule("organization_closed", ConstMessagesJson.ORGANIZATION_IS_CLOSED);
        if (input.confirm.trim() !== String(current.name)) {
            throw new OrganizationRuleError("invalid", "confirm must be the exact name of the workspace").withFields(fieldError("confirm", "invalid", { reason: "name_mismatch" }));
        }
        // The same answer whether the account does not exist, is not active or is not a member: nothing tells which accounts exist
        const field = input.userId !== null ? "user_id" : "email";
        const notAMember = () => new OrganizationRuleError("invalid", "The new owner must be an active member of the workspace: invite them first")
            .withFields(fieldError(field, "invalid", { reason: "not_a_member" }));
        const users: any[] = input.userId !== null
            ? await (await this.db()).query("SELECT id, account_status, role_code FROM users WHERE id = ? AND is_deleted = 0 LIMIT 1", [input.userId])
            : await (await this.db()).query("SELECT id, account_status, role_code FROM users WHERE email = ? AND is_deleted = 0 LIMIT 1", [input.email]);
        if (users.length === 0 || users[0].account_status !== "active") throw notAMember();
        const newOwnerId = String(users[0].id);
        if (await isAgencyTeamOf(newOwnerId, clientId)) {
            throw new OrganizationRuleError("invalid", "The new owner must be a person of the client, not of the agency")
                .withFields(fieldError(field, "invalid", { reason: "agency_member" }));
        }
        const ownerRole = ownerRoleCode();
        const superAdmin = await getPermissionService().isSuperAdmin(String(users[0].role_code));
        const ended = await withTransaction(async (manager) => {
            const locked: any[] = await manager.query(
                "SELECT id, transferred_at FROM organizations WHERE id = ? AND parent_id = ? AND is_deleted = 0 LIMIT 1 FOR UPDATE", [clientId, agencyId]);
            if (locked.length === 0) throw notFound();
            if (locked[0].transferred_at !== null && locked[0].transferred_at !== undefined) {
                throw new OrganizationRuleError("client_already_transferred", "This workspace was handed over already");
            }
            // A person of the agency that also has a direct row in the workspace (hidden from the client until now) must not keep an access
            // the client never gave: the row is marked removed (soft, audited) and they enter only through what the client leaves the agency
            const direct: Array<{ id: number; user_id: string }> = await manager.query(
                "SELECT m.id, m.user_id FROM organization_members m INNER JOIN organization_members a ON a.organization_id = ? AND a.user_id = m.user_id " +
                "AND a.status <> 'removed' AND a.is_deleted = 0 WHERE m.organization_id = ? AND m.status <> 'removed' AND m.is_deleted = 0 FOR UPDATE", [agencyId, clientId]);
            const directEnded: string[] = [];
            for (const row of direct) {
                await manager.query("UPDATE organization_members SET status = 'removed' WHERE id = ?", [row.id]);
                directEnded.push(...await this.sessions.endInOrganization(clientId, String(row.user_id), "organization_removed", actor.userId));
                await eventBus.publish("organization.member_removed", { organizationId: clientId, userId: String(row.user_id), via: "agency_transfer", context });
            }
            // The membership of the new owner is locked after the row of the workspace (the order of the rest: workspace, memberships, account)
            const rows: Array<{ id: number; role_code: string }> = await manager.query(
                "SELECT id, role_code FROM organization_members WHERE organization_id = ? AND user_id = ? AND status = 'active' AND is_deleted = 0 LIMIT 1 FOR UPDATE",
                [clientId, newOwnerId]);
            if (rows.length === 0) throw notAMember();
            // The workspace has one more owner: the limit of the account applies (the super admin has none)
            await assertCanOwnAnother(manager, newOwnerId, superAdmin);
            // 2.1p: a paused workspace can be handed over, and the transfer resumes it (it no longer counts against the plan of the agency)
            await manager.query("UPDATE organizations SET transferred_at = ?, collaborator_role = NULL, paused_at = NULL, paused_reason = NULL WHERE id = ?", [new Date(), clientId]);
            await runWithTenant(clientId, () => this.members.update(rows[0].id, { role_code: ownerRole }, false));
            const sessions = [
                ...directEnded,
                ...await this.sessions.endInOrganization(clientId, newOwnerId, "organization_role_changed", actor.userId),
                ...await endAgencyTeamSessions(this.sessions, agencyId, null, "organization_role_changed", actor.userId, clientId),
            ];
            await eventBus.publish("organization.member_changed", {
                organizationId: clientId, userId: newOwnerId, changes: { role_code: { from: String(rows[0].role_code), to: ownerRole } }, context,
            });
            // The cards that anybody of the agency saved in the workspace, now or before, stop paying it
            const team: Array<{ user_id: string }> = await manager.query("SELECT DISTINCT user_id FROM organization_members WHERE organization_id = ?", [agencyId]);
            const payment = await releasePayers({ organizationId: clientId, from: team.map(row => String(row.user_id)), to: newOwnerId }, context);
            await eventBus.publish("organization.client_transferred", { organizationId: clientId, agencyId, toUserId: newOwnerId, payment, context });
            return sessions;
        });
        await markSessionsEnded(ended);
        return this.viewOf(await this.childRow(null, agencyId, clientId));
    }

    /** The workspace [clientId] after a transfer, with the name of its agency; a workspace that was not handed over (or is not one) is a 404. */
    private async handedOver(manager: EntityManager | null, clientId: string): Promise<any> {
        this.assertEnabled();
        const rows: any[] = await (manager ?? (await this.db())).query(
            "SELECT c.id, c.parent_id, c.transferred_at, c.collaborator_role, a.name AS agency_name FROM organizations c " +
            "INNER JOIN organizations a ON a.id = c.parent_id WHERE c.id = ? AND c.parent_id IS NOT NULL AND c.transferred_at IS NOT NULL AND c.is_deleted = 0 LIMIT 1", [clientId]);
        if (rows.length === 0) throw notFound();
        return rows[0];
    }

    private accessViewOf(row: any): AgencyAccessView {
        return {
            agency_name: String(row.agency_name), state: row.collaborator_role ? "collaborator" : "pending",
            collaborator_role: row.collaborator_role ?? null, transferred_at: isoOf(row.transferred_at),
        };
    }

    /** GET /organization/agency_access: what the agency that handed this workspace over may do in it (the owner decides). */
    async accessOf(clientId: string): Promise<AgencyAccessView> {
        return this.accessViewOf(await this.handedOver(null, clientId));
    }

    /**
     * PUT /organization/agency_access { role_code }: the agency stays as a collaborator with [roleCode] at most (the rule of the agency may
     * give less). The owner can take it away with DELETE. The role is one the owner could give a member.
     */
    async keepAgency(actor: RoleActor, clientId: string, roleCode: string, context: EventContext): Promise<AgencyAccessView> {
        const row = await this.handedOver(null, clientId);
        const permissions = getPermissionService();
        const role = await permissions.roleOf(roleCode, clientId);
        if (role === null) throw new RoleRuleError("unknown_role", "Unknown role code: use one of the codes of GET /roles");
        if (role.code === ownerRoleCode() || role.systemKey === "owner" || role.systemKey === "super_admin") {
            throw new RoleRuleError("forbidden_level", "The agency never gets the owner role");
        }
        assertCanGiveInOrganization(actor, role);
        if (!actor.isSuperAdmin && role.level >= actor.level) throw new RoleRuleError("forbidden_level", "You can only give roles of a level lower than yours");
        assertHoldsPermissionsOf(actor, role, await permissionsHeldBy(actor, permissions));
        const ended = await withTransaction(async (manager) => {
            await manager.query("UPDATE organizations SET collaborator_role = ? WHERE id = ?", [role.code, clientId]);
            const sessions = await endAgencyTeamSessions(this.sessions, String(row.parent_id), null, "organization_role_changed", actor.userId, clientId);
            await eventBus.publish("organization.agency_access_changed",
                { organizationId: clientId, agencyId: String(row.parent_id), action: row.collaborator_role ? "changed" : "kept", collaboratorRole: role.code, context });
            return sessions;
        });
        await markSessionsEnded(ended);
        return this.accessOf(clientId);
    }

    /**
     * DELETE /organization/agency_access: the agency leaves the workspace for good (parent_id becomes null: it is a normal company now,
     * independent of any agency). Its team's sessions in it end and its assignments to it are removed. Nothing else is deleted.
     */
    async dismissAgency(actor: RoleActor, clientId: string, context: EventContext): Promise<{ left: true }> {
        const row = await this.handedOver(null, clientId);
        const agencyId = String(row.parent_id);
        const ended = await withTransaction(async (manager) => {
            // The sessions are found through parent_id, so they end before it is cleared
            const sessions = await endAgencyTeamSessions(this.sessions, agencyId, null, "organization_role_changed", actor.userId, clientId);
            await manager.query("UPDATE organizations SET parent_id = NULL, transferred_at = NULL, collaborator_role = NULL WHERE id = ?", [clientId]);
            await manager.query("UPDATE organization_client_assignments SET is_deleted = 1, updated_date = ? WHERE client_id = ? AND is_deleted = 0", [new Date(), clientId]);
            await eventBus.publish("organization.agency_access_changed", { organizationId: clientId, agencyId, action: "left", collaboratorRole: null, context });
            return sessions;
        });
        await markSessionsEnded(ended);
        return { left: true };
    }
}
