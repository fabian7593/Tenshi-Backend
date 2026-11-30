import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { UsageCounter } from "tenshi/entity/UsageCounter";

/*
    The counters of the quotas (table usage_counters), with an atomic "consume". The owner is the
    user, or in multi-tenant mode the organization (B1, tenshi/billing/BillingOwner.ts):

        1. INSERT ... ON DUPLICATE KEY UPDATE id = id      the row of (owner, metric, period) exists (count 0)
        2. UPDATE usage_counters SET count = count + n
             WHERE owner_id = ? AND metric = ? AND period_key = ? AND count + n <= limit

    The limit is in the condition of the UPDATE: the database checks it and adds in one step, holding
    the lock of the row, so two requests at the same moment are put in line and the second one sees
    the count of the first. The counter can never go over the limit, also with many processes.

    Why two statements and not only "INSERT ... ON DUPLICATE KEY UPDATE count = IF(count + n <= limit, ...)":
    to know whether it was consumed we need the number of changed rows, and the MySQL driver connects
    with the flag FOUND_ROWS, with which "updated to the same value" and "inserted" both answer 1. The
    UPDATE with a WHERE has no such doubt: 1 = consumed, 0 = the limit was reached.
*/
export class QuotaRepository extends GenericRepository {

    constructor() {
        super(UsageCounter);
    }

    /** Adds [amount] when it keeps the count at most [limit]. true = consumed. */
    async consume(ownerId: string, metric: string, periodKey: string, amount: number, limit: number, tenantId: string | null = null): Promise<boolean> {
        const manager = await this.getEntityManager();
        const now = new Date();
        await manager.query(
            "INSERT INTO usage_counters (owner_id, tenant_id, metric, period_key, count, created_date, updated_date) VALUES (?, ?, ?, ?, 0, ?, ?) " +
            "ON DUPLICATE KEY UPDATE id = id",
            [ownerId, tenantId, metric, periodKey, now, now]);
        const result = await manager.query(
            "UPDATE usage_counters SET count = count + ?, updated_date = ? WHERE owner_id = ? AND metric = ? AND period_key = ? AND count + ? <= ?",
            [amount, now, ownerId, metric, periodKey, amount, limit]);
        return Number(result?.affectedRows ?? 0) === 1;
    }

    /** Gives back [amount] (the work the quota was for failed). Never below 0. */
    async release(ownerId: string, metric: string, periodKey: string, amount: number): Promise<void> {
        const manager = await this.getEntityManager();
        await manager.query(
            "UPDATE usage_counters SET count = GREATEST(CAST(count AS SIGNED) - ?, 0) WHERE owner_id = ? AND metric = ? AND period_key = ?",
            [amount, ownerId, metric, periodKey]);
    }

    /** The count of one period (0 when nothing was used). */
    async countOf(ownerId: string, metric: string, periodKey: string): Promise<number> {
        const manager = await this.getEntityManager();
        const row = await manager.findOne(UsageCounter, { where: { owner_id: ownerId, metric, period_key: periodKey } });
        return Number(row?.count ?? 0);
    }
}
