import { EntityManager } from "typeorm";
import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { PaymentEvent } from "tenshi/entity/PaymentEvent";
import { Refund } from "tenshi/entity/Refund";
import { PaymentProof } from "tenshi/entity/PaymentProof";
import { isDuplicateKeyError } from "tenshi/queue/JobRepository";

/*
    The records that hang from a payment: the webhooks received (payment_events), the refunds and
    the receipts of manual payments (payment_proofs). One small repository each.
*/

export class PaymentEventRepository extends GenericRepository {
    constructor() {
        super(PaymentEvent);
    }

    /**
     * Stores a received event. null when (provider, provider_event_id) is already there: the same
     * event was received before and must not be processed again.
     */
    async insertOnce(row: Pick<PaymentEvent, "provider" | "provider_event_id" | "type" | "summary">): Promise<PaymentEvent | null> {
        const manager = await this.getEntityManager();
        try {
            return await manager.save(PaymentEvent, Object.assign(new PaymentEvent(), {
                ...row, status: "received", payment_id: null, error: null, received_at: new Date(), processed_at: null,
            }));
        } catch (error) {
            if (isDuplicateKeyError(error)) return null;
            throw error;
        }
    }

    async findEvent(id: number): Promise<PaymentEvent | null> {
        return (await this.getEntityManager()).findOne(PaymentEvent, { where: { id } });
    }

    async finish(id: number, status: "processed" | "ignored" | "failed", paymentId: number | null, error: string | null): Promise<void> {
        const manager = await this.getEntityManager();
        await manager.query("UPDATE payment_events SET status = ?, payment_id = ?, error = ?, processed_at = ? WHERE id = ?",
            [status, paymentId, error === null ? null : error.slice(0, 500), new Date(), id]);
    }

    async forPayment(paymentId: number): Promise<PaymentEvent[]> {
        return (await this.getEntityManager()).find(PaymentEvent, { where: { payment_id: paymentId }, order: { id: "ASC" } });
    }
}

export class RefundRepository extends GenericRepository {
    constructor() {
        super(Refund);
    }

    async saveRefund(refund: Partial<Refund>, manager?: EntityManager): Promise<Refund> {
        const target = manager ?? await this.getEntityManager();
        return target.save(Refund, Object.assign(new Refund(), refund));
    }

    async forPayment(paymentId: number, manager?: EntityManager): Promise<Refund[]> {
        const target = manager ?? await this.getEntityManager();
        return target.find(Refund, { where: { payment_id: paymentId }, order: { id: "ASC" } });
    }

    /** The refund made with [key] ("<admin id>:<Idempotency-Key>"), read with a lock inside the transaction of [manager]. */
    async lockByIdempotencyKey(key: string, manager: EntityManager): Promise<Refund | null> {
        const rows = await manager.query("SELECT * FROM refunds WHERE idempotency_key = ? FOR UPDATE", [key]);
        return rows.length > 0 ? Object.assign(new Refund(), rows[0], { amount: Number(rows[0].amount) }) : null;
    }

    /**
     * The sum of the refunds of [paymentId] still waiting for their provider: "pending", and B1
     * "unknown" (no clear answer: the provider may have refunded it). They already count as refunded,
     * so another refund can never go over what is left.
     */
    async pendingTotal(paymentId: number, manager: EntityManager): Promise<number> {
        const rows = await manager.query(
            "SELECT COALESCE(SUM(amount), 0) AS total FROM refunds WHERE payment_id = ? AND status IN ('pending', 'unknown') FOR UPDATE", [paymentId]);
        return Number(rows?.[0]?.total ?? 0);
    }

    /** The refund [id] locked until the transaction of [manager] ends, or null. */
    async lockRefund(id: number, manager: EntityManager): Promise<Refund | null> {
        const rows = await manager.query("SELECT * FROM refunds WHERE id = ? FOR UPDATE", [id]);
        return rows.length > 0 ? Object.assign(new Refund(), rows[0], { amount: Number(rows[0].amount) }) : null;
    }

    /**
     * B1, what the reconciliation asks the providers: every "unknown" refund, and the "pending" ones
     * older than [pendingBefore] (the provider said it would finish them later).
     */
    async openRefunds(pendingBefore: Date, limit: number = 200): Promise<Refund[]> {
        const manager = await this.getEntityManager();
        const rows = await manager.query(
            "SELECT * FROM refunds WHERE status = 'unknown' OR (status = 'pending' AND created_date <= ?) ORDER BY id LIMIT ?", [pendingBefore, limit]);
        return rows.map((row: any) => Object.assign(new Refund(), row, { amount: Number(row.amount) }));
    }

    /** The refunds of [paymentId] that are still open (pending or unknown), oldest first. */
    async openOf(paymentId: number, manager?: EntityManager): Promise<Refund[]> {
        const target = manager ?? await this.getEntityManager();
        const rows = await target.query("SELECT * FROM refunds WHERE payment_id = ? AND status IN ('pending', 'unknown') ORDER BY id", [paymentId]);
        return rows.map((row: any) => Object.assign(new Refund(), row, { amount: Number(row.amount) }));
    }
}

export class PaymentProofRepository extends GenericRepository {
    constructor() {
        super(PaymentProof);
    }

    async saveProof(proof: Partial<PaymentProof>, manager?: EntityManager): Promise<PaymentProof> {
        const target = manager ?? await this.getEntityManager();
        return target.save(PaymentProof, Object.assign(new PaymentProof(), proof));
    }

    async forPayment(paymentId: number, manager?: EntityManager): Promise<PaymentProof[]> {
        const target = manager ?? await this.getEntityManager();
        return target.find(PaymentProof, { where: { payment_id: paymentId }, order: { id: "ASC" } });
    }

    async findProof(id: number): Promise<PaymentProof | null> {
        return (await this.getEntityManager()).findOne(PaymentProof, { where: { id } });
    }

    /** Marks the receipts still waiting (submitted) of a payment as reviewed. */
    async review(paymentId: number, status: "approved" | "rejected", reviewer: string, note: string | null, manager: EntityManager): Promise<void> {
        await manager.query(
            "UPDATE payment_proofs SET status = ?, reviewed_by = ?, review_note = ?, reviewed_at = ? WHERE payment_id = ? AND status = 'submitted'",
            [status, reviewer, note === null ? null : note.slice(0, 500), new Date(), paymentId]);
    }
}
