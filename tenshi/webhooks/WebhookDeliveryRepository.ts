import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { WebhookDelivery } from "tenshi/entity/WebhookDelivery";

/** What one attempt left in the row. */
export interface DeliveryAttempt {
    status: WebhookDelivery["status"];
    responseCode: number | null;
    durationMs: number | null;
    responseBody: string | null;
    error: string | null;
    delivered: boolean;
}

/** The SQL of webhook_deliveries. */
export class WebhookDeliveryRepository extends GenericRepository {

    constructor() {
        super(WebhookDelivery);
    }

    async findDelivery(id: number): Promise<WebhookDelivery | null> {
        const manager = await this.getEntityManager();
        return manager.findOne(WebhookDelivery, { where: { id } });
    }

    async createDelivery(row: Pick<WebhookDelivery, "endpoint_id" | "event" | "event_id" | "payload">): Promise<WebhookDelivery> {
        const manager = await this.getEntityManager();
        const now = new Date();
        return manager.save(WebhookDelivery, Object.assign(new WebhookDelivery(), {
            ...row, status: "pending", attempts: 0, response_code: null, duration_ms: null, response_body: null,
            last_error: null, created_date: now, updated_date: now, delivered_at: null,
        }));
    }

    /** Writes the result of one attempt (one more attempt counted). */
    async recordAttempt(id: number, attempt: DeliveryAttempt): Promise<void> {
        const manager = await this.getEntityManager();
        await manager.query(
            "UPDATE webhook_deliveries SET status = ?, attempts = attempts + 1, response_code = ?, duration_ms = ?, " +
            "response_body = ?, last_error = ?, delivered_at = ? WHERE id = ?",
            [attempt.status, attempt.responseCode, attempt.durationMs, attempt.responseBody,
             attempt.error === null ? null : attempt.error.slice(0, 500), attempt.delivered ? new Date() : null, id]);
    }

    async setStatus(id: number, status: WebhookDelivery["status"], error: string | null): Promise<void> {
        const manager = await this.getEntityManager();
        await manager.query("UPDATE webhook_deliveries SET status = ?, last_error = ? WHERE id = ?", [status, error === null ? null : error.slice(0, 500), id]);
    }

    /** One page of the deliveries of an endpoint, the newest first. */
    async listForEndpoint(endpointId: number, page: number, size: number): Promise<{ rows: WebhookDelivery[]; total: number }> {
        await this.ready();
        const [rows, total] = await this.getRepository().findAndCount({
            where: { endpoint_id: endpointId }, order: { id: "DESC" }, skip: (page - 1) * size, take: size,
        });
        return { rows, total };
    }

    /** Deletes the deliveries created before [before] (at most 5000 per call). */
    async purgeBefore(before: Date): Promise<number> {
        const manager = await this.getEntityManager();
        const result = await manager.query("DELETE FROM webhook_deliveries WHERE created_date < ? LIMIT 5000", [before]);
        return Number(result?.affectedRows ?? 0);
    }

    /** Deletes the deliveries of some endpoints (a deleted endpoint or account). */
    async deleteForEndpoints(endpointIds: number[]): Promise<void> {
        if (endpointIds.length === 0) return;
        const manager = await this.getEntityManager();
        await manager.query("DELETE FROM webhook_deliveries WHERE endpoint_id IN (?)", [endpointIds]);
    }
}
