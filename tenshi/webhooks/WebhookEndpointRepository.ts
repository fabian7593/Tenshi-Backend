import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { WebhookEndpoint } from "tenshi/entity/WebhookEndpoint";
import { ListQuery, applyListQuery } from "tenshi/generics/ListQuery";

/** An endpoint and the role of its owner (to know whether it may receive the events of every user). */
export interface EndpointWithOwnerRole {
    endpoint: WebhookEndpoint;
    ownerRole: string | null;
}

/** The SQL of webhook_endpoints. */
export class WebhookEndpointRepository extends GenericRepository {

    constructor() {
        super(WebhookEndpoint);
    }

    async findEndpoint(id: number): Promise<WebhookEndpoint | null> {
        const manager = await this.getEntityManager();
        return manager.findOne(WebhookEndpoint, { where: { id } });
    }

    /** One page of endpoints (of [userId], or of everybody when null), the newest first. */
    async listEndpoints(userId: string | null, page: number, size: number, list: ListQuery | null = null): Promise<{ rows: WebhookEndpoint[]; total: number }> {
        await this.ready();
        const query = this.getRepository().createQueryBuilder("e");
        if (userId !== null) query.where("e.user_id = :userId", { userId });
        query.orderBy("e.id", "DESC");
        if (list !== null) applyListQuery(query, "e", list);
        const [rows, total] = await query.skip((page - 1) * size).take(size).getManyAndCount();
        return { rows, total };
    }

    async countForUser(userId: string): Promise<number> {
        await this.ready();
        return this.getRepository().count({ where: { user_id: userId } });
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

    /** Deletes every endpoint of a user (a deleted account). Returns their ids. */
    async deleteForUser(userId: string): Promise<number[]> {
        const manager = await this.getEntityManager();
        const ids = (await manager.find(WebhookEndpoint, { where: { user_id: userId }, select: ["id"] })).map(row => row.id);
        if (ids.length > 0) await manager.delete(WebhookEndpoint, ids);
        return ids;
    }
}
