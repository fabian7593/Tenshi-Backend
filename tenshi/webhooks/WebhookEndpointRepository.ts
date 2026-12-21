import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { WebhookEndpoint } from "tenshi/entity/WebhookEndpoint";
import { ListQuery, applyListQuery } from "tenshi/generics/ListQuery";
import { getSuperAdminRole } from "tenshi/rbac/SuperAdmin";

/** An endpoint and the role of its owner (to know whether it may receive the events of every company). */
export interface EndpointWithOwnerRole {
    endpoint: WebhookEndpoint;
    ownerRole: string | null;
}

/**
 * Phase 4, whose destinations a screen shows and changes:
 *  - organization: the ones of a company (multi-tenant), shared by its owner and admins;
 *  - platform: the ones of the super admin (no company), shared by every super admin;
 *  - personal: the ones of one person (a SaaS without companies).
 */
export type WebhookSpace =
    | { kind: "organization"; organizationId: string }
    | { kind: "platform" }
    | { kind: "personal"; userId: string };

/** The reason Tenshi writes in off_reason when a destination paused by itself. */
export const PAUSED_FOR_FAILURES = "failures";

/**
 * The SQL of webhook_endpoints. Every query says its company by itself (the rows of the platform have none), so it does not use
 * the generic filter of the tenant entities.
 */
export class WebhookEndpointRepository extends GenericRepository {

    constructor() {
        super(WebhookEndpoint);
    }

    async findEndpoint(id: number): Promise<WebhookEndpoint | null> {
        const manager = await this.getEntityManager();
        return manager.findOne(WebhookEndpoint, { where: { id } });
    }

    /** The condition of [space] on the alias [alias], with its parameters. */
    private spaceWhere(space: WebhookSpace, alias: string): { sql: string; params: Record<string, string> } {
        switch (space.kind) {
            case "organization":
                return { sql: `${alias}.organization_id = :organizationId`, params: { organizationId: space.organizationId } };
            case "platform":
                return { sql: `${alias}.organization_id IS NULL AND ${alias}.user_id IN (SELECT u.id FROM users u WHERE u.role_code = :superAdminRole)`,
                         params: { superAdminRole: getSuperAdminRole() ?? "" } };
            case "personal":
                return { sql: `${alias}.organization_id IS NULL AND ${alias}.user_id = :userId`, params: { userId: space.userId } };
        }
    }

    /** The endpoint [id] when it belongs to [space], else null (another company, another person). */
    async findInSpace(id: number, space: WebhookSpace): Promise<WebhookEndpoint | null> {
        await this.ready();
        const where = this.spaceWhere(space, "e");
        return (await this.getRepository().createQueryBuilder("e").where("e.id = :id", { id }).andWhere(where.sql, where.params).getOne()) ?? null;
    }

    /** One page of the endpoints of [space], the newest first. */
    async listEndpoints(space: WebhookSpace, page: number, size: number, list: ListQuery | null = null): Promise<{ rows: WebhookEndpoint[]; total: number }> {
        await this.ready();
        const where = this.spaceWhere(space, "e");
        const query = this.getRepository().createQueryBuilder("e").where(where.sql, where.params);
        query.orderBy("e.id", "DESC");
        if (list !== null) applyListQuery(query, "e", list);
        const [rows, total] = await query.skip((page - 1) * size).take(size).getManyAndCount();
        return { rows, total };
    }

    async countInSpace(space: WebhookSpace): Promise<number> {
        await this.ready();
        const where = this.spaceWhere(space, "e");
        return this.getRepository().createQueryBuilder("e").where(where.sql, where.params).getCount();
    }

    async saveEndpoint(endpoint: Partial<WebhookEndpoint>): Promise<WebhookEndpoint> {
        const manager = await this.getEntityManager();
        return manager.save(WebhookEndpoint, Object.assign(new WebhookEndpoint(), endpoint));
    }

    async deleteEndpoint(id: number): Promise<void> {
        const manager = await this.getEntityManager();
        await manager.delete(WebhookEndpoint, { id });
    }

    /**
     * The active endpoints subscribed to [event] (or to "*"), with the role of their owner. The list
     * of events is JSON text: the LIKE looks for the quoted name, so "payment" never matches
     * "payment.succeeded".
     */
    async activeForEvent(event: string): Promise<EndpointWithOwnerRole[]> {
        const manager = await this.getEntityManager();
        const rows: any[] = await manager.query(
            "SELECT e.*, u.role_code AS owner_role FROM webhook_endpoints e LEFT JOIN users u ON u.id = e.user_id " +
            "WHERE e.is_active = 1 AND (e.events LIKE ? OR e.events LIKE ?)",
            [`%${JSON.stringify(event)}%`, `%"*"%`]);
        return rows.map(row => {
            const { owner_role, ...columns } = row;
            return { endpoint: Object.assign(new WebhookEndpoint(), columns), ownerRole: owner_role ?? null };
        });
    }

    /** The role of the account [userId] (null: the account is gone). */
    async roleOf(userId: string): Promise<string | null> {
        const manager = await this.getEntityManager();
        const rows: Array<{ role_code: string | null }> = await manager.query("SELECT role_code FROM users WHERE id = ? LIMIT 1", [userId]);
        return rows[0]?.role_code ?? null;
    }

    /** An attempt failed: the endpoint fails since [since] (kept when it already failed). */
    async markFailing(id: number, since: Date): Promise<void> {
        const manager = await this.getEntityManager();
        await manager.query("UPDATE webhook_endpoints SET failing_since = COALESCE(failing_since, ?) WHERE id = ?", [since, id]);
    }

    /** A delivery ended failed (after its retries): one more failure in a row. Answers how many in a row now. */
    async addFailure(id: number, since: Date): Promise<number> {
        const manager = await this.getEntityManager();
        await manager.query(
            "UPDATE webhook_endpoints SET consecutive_failures = consecutive_failures + 1, failing_since = COALESCE(failing_since, ?) WHERE id = ?", [since, id]);
        const rows: Array<{ consecutive_failures: number }> = await manager.query("SELECT consecutive_failures FROM webhook_endpoints WHERE id = ?", [id]);
        return Number(rows[0]?.consecutive_failures ?? 0);
    }

    /** A delivery arrived: the endpoint works again. */
    async markWorking(id: number): Promise<void> {
        const manager = await this.getEntityManager();
        await manager.query(
            "UPDATE webhook_endpoints SET consecutive_failures = 0, failing_since = NULL WHERE id = ? AND (consecutive_failures <> 0 OR failing_since IS NOT NULL)", [id]);
    }

    /** Pauses an endpoint that keeps failing. true only for the call that paused it (the notice goes once). */
    async pauseForFailures(id: number): Promise<boolean> {
        const manager = await this.getEntityManager();
        const result: any = await manager.query(
            "UPDATE webhook_endpoints SET is_active = 0, off_reason = ? WHERE id = ? AND is_active = 1", [PAUSED_FOR_FAILURES, id]);
        return Number(result?.affectedRows ?? 0) === 1;
    }
}
