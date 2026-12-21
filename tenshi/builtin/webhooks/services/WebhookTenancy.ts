import { TenancyMove } from "@TenshiJS/modules/defineModule";
import { getSuperAdminRole } from "@TenshiJS/rbac/SuperAdmin";

/*
    Phase 4: the destinations of the webhooks when the data moves to multi-tenant mode (tenancy:to-multi). Without
    companies, a destination of the super admin receives the events of everybody: it is the platform's, and in
    multi-tenant mode that is a row without a company (see WebhookEndpoint). The strategy "per-user" leaves the rows of
    the super admin without a company already; "shared" gives every row the default company, so this gives the
    destinations of the super admin back to the platform, where they keep receiving the events of every company.
    To single there is nothing to do: without companies the column is not read.
*/

/** After a move to multi, the destinations of the super admin are the platform's again; returns how many changed. */
export async function moveWebhookDestinations(move: TenancyMove, superRole: string | null = getSuperAdminRole()): Promise<number> {
    if (move.to !== "multi" || !superRole) return 0;
    const [table] = await move.query(
        "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'webhook_endpoints'");
    if (Number(table?.n ?? 0) === 0) return 0;
    const result = await move.query(
        "UPDATE webhook_endpoints e INNER JOIN users u ON u.id = e.user_id SET e.organization_id = NULL " +
        "WHERE u.role_code = ? AND e.organization_id IS NOT NULL", [superRole]);
    return Number(result?.affectedRows ?? 0);
}
