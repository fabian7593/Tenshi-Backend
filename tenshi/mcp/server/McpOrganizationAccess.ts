import { EntityManager } from "typeorm";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { McpOrganizationSetting } from "tenshi/entity/McpOrganizationSetting";
import { EventContext } from "tenshi/events/TenshiEvents";
import { recordAudit } from "tenshi/audit/AuditRecorder";
import { withTransaction } from "tenshi/persistance/Transaction";

/*
    Phase 4: what a company decides about the MCP server of Tenshi (multi-tenant).

        await tokensAllowedIn(organizationId);              // may its people connect their own AI?
        await setTokensAllowed(organizationId, false, ...);  // its owner or an admin turns it off

    Off: no new MCP token is made in the company, and the ones it has stop working at once (every request checks
    it again); they are not deleted, so turning it on again brings them back. A company without a row allows it.
*/

/** The permission of the owner and the admins of a company to decide it. */
export const MCP_ORGANIZATION_PERMISSION = "mcp.organization";

/** Whether the people of [organizationId] may connect their own AI (true when the company never decided). */
export async function tokensAllowedIn(organizationId: string, manager: EntityManager | null = null): Promise<boolean> {
    const reader = manager ?? (await Database.getInstance()).manager;
    const row = await reader.findOne(McpOrganizationSetting, { where: { organization_id: organizationId } });
    return row === null ? true : row.tokens_allowed !== false;
}

/** Saves the decision of a company, with a security event of the audit trail (only when it changes). */
export async function setTokensAllowed(organizationId: string, allowed: boolean, context: EventContext): Promise<boolean> {
    return withTransaction(async (manager) => {
        const now = new Date();
        const row = await manager.findOne(McpOrganizationSetting, { where: { organization_id: organizationId }, lock: { mode: "pessimistic_write" } });
        const before = row === null ? true : row.tokens_allowed !== false;
        if (row === null) {
            await manager.save(McpOrganizationSetting, Object.assign(new McpOrganizationSetting(), {
                organization_id: organizationId, tokens_allowed: allowed, updated_by: context.actorId ?? null, created_date: now, updated_date: now,
            }));
        } else {
            await manager.update(McpOrganizationSetting, { organization_id: organizationId }, {
                tokens_allowed: allowed, updated_by: context.actorId ?? null, updated_date: now,
            });
        }
        if (before !== allowed) {
            await recordAudit({
                action: "mcp.organization_changed", entity: "organization", entityId: organizationId, security: true,
                context: { ...context, organizationId }, changes: { connect_allowed: allowed },
            }, manager);
        }
        return allowed;
    });
}
