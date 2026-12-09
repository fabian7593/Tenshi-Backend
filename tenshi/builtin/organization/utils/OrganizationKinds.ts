import { EntityManager } from "typeorm";
import { limitOf } from "@TenshiJS/billing/Plans";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { agencyEnabled, isAgencyTeamOf } from "@TenshiJS/tenancy/AgencyAccess";
import { planOf } from "@TenshiJS/builtin/organization/services/OrganizationSeats";

/*
    2.1p (A6/A7): what KIND of company each one is, worked out in ONE place for every route that shows it (GET /me/organizations,
    GET /me/context, the platform console):

      agency     a company that owns at least one client workspace (not handed over, not closed; a paused one counts), or whose plan
                 allows client workspaces (billing on, the limit client_workspaces above 0): the web then offers GET /me/client_workspaces
      client     a workspace the agency still owns, for a person who enters it THROUGH the agency (and for the platform console); its
                 agency { id, name } goes with it
      standard   everything else: a workspace that was handed over, and a workspace the agency still owns for its own people (they never
                 learn there is an agency)

    paused says whether the company is a paused client workspace (nobody enters it). With TENANCY.SUB_ACCOUNTS off everything is standard.
*/

export type OrganizationKindCode = "standard" | "agency" | "client";

/** The kind of one company, for one viewer. */
export interface OrganizationKind {
    kind: OrganizationKindCode;
    /** The agency of a client workspace (only with kind client) */
    agency: { id: string; name: string } | null;
    paused: boolean;
}

/**
 * The kinds of [organizationIds] as [viewerId] sees them (null: the platform console, which sees what each company really is). Grouped
 * queries: one for the companies, one for the workspaces they own; with billing on, the plan of each company that owns none.
 */
export async function kindsOf(viewerId: string | null, organizationIds: string[], manager: EntityManager | null = null): Promise<Map<string, OrganizationKind>> {
    const kinds = new Map<string, OrganizationKind>();
    const ids = [...new Set(organizationIds)];
    if (ids.length === 0) return kinds;
    const em = manager ?? (await Database.getInstance()).manager;
    const rows: Array<{ id: string; parent_id: string | null; transferred_at: unknown; paused_at: unknown; agency_name: string | null }> = await em.query(
        "SELECT o.id, o.parent_id, o.transferred_at, o.paused_at, a.name AS agency_name FROM organizations o LEFT JOIN organizations a ON a.id = o.parent_id " +
        "WHERE o.id IN (?)", [ids]);
    const set = (value: unknown): boolean => value !== null && value !== undefined;
    for (const row of rows) kinds.set(String(row.id), { kind: "standard", agency: null, paused: set(row.paused_at) });
    if (!agencyEnabled()) return kinds;

    const tops = rows.filter(row => row.parent_id === null).map(row => String(row.id));
    const owning = new Set<string>();
    if (tops.length > 0) {
        const owned: Array<{ parent_id: string }> = await em.query(
            "SELECT DISTINCT parent_id FROM organizations WHERE parent_id IN (?) AND transferred_at IS NULL AND status <> 'closed' AND is_deleted = 0",
            [tops]);
        for (const row of owned) owning.add(String(row.parent_id));
    }
    const billing = isModuleActive("billing");
    for (const row of rows) {
        const id = String(row.id);
        const current = kinds.get(id)!;
        if (row.parent_id === null) {
            if (owning.has(id) || (billing && ((await limitOf(await planOf(id), "client_workspaces")) ?? 0) > 0)) current.kind = "agency";
        } else if (!set(row.transferred_at) && (viewerId === null || await isAgencyTeamOf(viewerId, id, em))) {
            current.kind = "client";
            current.agency = { id: String(row.parent_id), name: String(row.agency_name ?? "") };
        }
    }
    return kinds;
}

/** The kind of one company for [viewerId] (standard when it does not exist). */
export async function kindOf(viewerId: string | null, organizationId: string, manager: EntityManager | null = null): Promise<OrganizationKind> {
    return (await kindsOf(viewerId, [organizationId], manager)).get(organizationId) ?? { kind: "standard", agency: null, paused: false };
}
