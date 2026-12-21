import { Brackets, EntityManager } from "typeorm";
import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { Payment } from "tenshi/entity/Payment";
import { ListQuery, applyListQuery } from "tenshi/generics/ListQuery";

/** Filters of the admin listing (GET /payments). */
export interface PaymentFilters {
    userId?: string | null;
    /** The company the payment was made for; null: the ones of no company; undefined: any */
    organizationId?: string | null;
    status?: string | null;
    provider?: string | null;
    flow?: string | null;
    from?: Date | null;
    to?: Date | null;
    /** Who paid or the company, by a part of the name or the email of the person, or of the name of the company */
    payer?: string | null;
    /** The sort, search and filters of the list convention (ListQuery.ts) */
    list?: ListQuery | null;
}

/** Who a payment is of, with names: the company it was paid for (null in single mode) and the account that paid it (null: the account does not exist any more). */
export interface PaymentPayer {
    organization: { id: string; name: string } | null;
    payer: { id: string; name: string; email: string } | null;
}

/** The SQL of payments. Methods with [manager] work inside a transaction of the caller. */
export class PaymentRepository extends GenericRepository {

    constructor() {
        super(Payment);
    }

    private async target(manager?: EntityManager): Promise<EntityManager> {
        return manager ?? this.getEntityManager();
    }

    async findPayment(id: number, manager?: EntityManager): Promise<Payment | null> {
        return (await this.target(manager)).findOne(Payment, { where: { id } });
    }

    /** The payment [id] locked until the transaction of [manager] ends (two changes never mix). */
    async lockPayment(id: number, manager: EntityManager): Promise<Payment | null> {
        const rows = await manager.query("SELECT * FROM payments WHERE id = ? FOR UPDATE", [id]);
        return rows.length > 0 ? Object.assign(new Payment(), rows[0], { amount: Number(rows[0].amount), amount_refunded: Number(rows[0].amount_refunded) }) : null;
    }

    async findByIdempotencyKey(key: string, manager?: EntityManager): Promise<Payment | null> {
        return (await this.target(manager)).findOne(Payment, { where: { idempotency_key: key } });
    }

    /** The payment of a provider by its id there, or by our reference (some providers only send that back). */
    async findForProvider(provider: string, providerPaymentId: string | null | undefined, reference: string | null | undefined): Promise<Payment | null> {
        const manager = await this.target();
        if (providerPaymentId) {
            const found = await manager.findOne(Payment, { where: { provider, provider_payment_id: providerPaymentId } });
            if (found) return found;
        }
        return reference ? manager.findOne(Payment, { where: { provider, reference } }) : null;
    }

    async savePayment(payment: Partial<Payment>, manager?: EntityManager): Promise<Payment> {
        return (await this.target(manager)).save(Payment, Object.assign(new Payment(), payment));
    }

    async list(filters: PaymentFilters, page: number, size: number): Promise<{ rows: Payment[]; total: number }> {
        await this.ready();
        const query = this.getRepository().createQueryBuilder("p");
        if (filters.userId) query.andWhere("p.user_id = :userId", { userId: filters.userId });
        if (filters.organizationId === null) query.andWhere("p.organization_id IS NULL");
        else if (filters.organizationId !== undefined) query.andWhere("p.organization_id = :organizationId", { organizationId: filters.organizationId });
        if (filters.status) query.andWhere("p.status = :status", { status: filters.status });
        if (filters.provider) query.andWhere("p.provider = :provider", { provider: filters.provider });
        if (filters.flow) query.andWhere("p.flow = :flow", { flow: filters.flow });
        if (filters.from) query.andWhere("p.created_date >= :from", { from: filters.from });
        if (filters.to) query.andWhere("p.created_date <= :to", { to: filters.to });
        if (filters.payer) {
            const like = `%${filters.payer.replace(/[\\%_]/g, char => `\\${char}`)}%`;
            query.andWhere(new Brackets(where => where
                .where("p.user_id IN (SELECT u.id FROM users u WHERE u.email LIKE :payer OR CONCAT_WS(' ', u.first_name, u.last_name) LIKE :payer)", { payer: like })
                .orWhere("p.organization_id IN (SELECT o.id FROM organizations o WHERE o.name LIKE :payer)", { payer: like })));
        }
        query.orderBy("p.id", "DESC");
        if (filters.list) applyListQuery(query, "p", filters.list);
        const [rows, total] = await query.skip((page - 1) * size).take(size).getManyAndCount();
        return { rows, total };
    }

    /** 2.1w: the names of who paid each payment of a page, in two grouped queries (never one per row), by the id of the payment. */
    async payersOf(payments: Payment[]): Promise<Map<number, PaymentPayer>> {
        const manager = await this.target();
        const organizationIds = [...new Set(payments.map(item => item.organization_id).filter((id): id is string => typeof id === "string" && id !== ""))];
        const userIds = [...new Set(payments.map(item => item.user_id).filter((id): id is string => typeof id === "string" && id !== ""))];
        const organizations = new Map<string, { id: string; name: string }>();
        const people = new Map<string, { id: string; name: string; email: string }>();
        if (organizationIds.length > 0) {
            for (const row of await manager.query("SELECT id, name FROM organizations WHERE id IN (?)", [organizationIds])) {
                organizations.set(String(row.id), { id: String(row.id), name: String(row.name) });
            }
        }
        if (userIds.length > 0) {
            for (const row of await manager.query("SELECT id, first_name, last_name, email FROM users WHERE id IN (?)", [userIds])) {
                people.set(String(row.id), { id: String(row.id), name: [row.first_name, row.last_name].filter(Boolean).join(" "), email: String(row.email ?? "") });
            }
        }
        return new Map(payments.map(item => [Number(item.id), {
            organization: item.organization_id ? (organizations.get(item.organization_id) ?? null) : null,
            payer: people.get(item.user_id) ?? null,
        }]));
    }

    /**
     * 2.1x. The payments [ids] with the id of their receipt (null when it has none), in ONE query: what a page of the credits history shows of
     * the payment of each purchase.
     */
    async withReceiptIds(ids: number[]): Promise<Map<number, { payment: Payment; receiptId: number | null }>> {
        const found = new Map<number, { payment: Payment; receiptId: number | null }>();
        if (ids.length === 0) return found;
        const manager = await this.target();
        const rows = await manager.query(
            "SELECT p.*, r.id AS tenshi_receipt_id FROM payments p LEFT JOIN receipts r ON r.payment_id = p.id WHERE p.id IN (?)", [[...new Set(ids)]]);
        for (const row of rows) {
            const { tenshi_receipt_id: receiptId, ...columns } = row;
            found.set(Number(row.id), { payment: manager.create(Payment, columns), receiptId: receiptId === null || receiptId === undefined ? null : Number(receiptId) });
        }
        return found;
    }

    /** Pending payments created between [olderThan] and [newerThan] (the reconciliation asks their provider). */
    async pendingBetween(newerThan: Date, olderThan: Date, limit: number = 200): Promise<Payment[]> {
        const manager = await this.target();
        const rows = await manager.query(
            "SELECT * FROM payments WHERE status IN ('pending', 'requires_action') AND provider <> 'manual' AND provider_payment_id IS NOT NULL " +
            "AND created_date > ? AND created_date <= ? ORDER BY id LIMIT ?", [newerThan, olderThan, limit]);
        return rows.map((row: any) => Object.assign(new Payment(), row, { amount: Number(row.amount), amount_refunded: Number(row.amount_refunded) }));
    }

    /**
     * The payments of a page of a provider (never a direct charge, nor a manual one) that were closed without being paid between [from] and
     * [to]. Only the ones made after a week before [notBefore] (when a payment nobody finishes expires): the index reads those, never every closed one.
     */
    async closedBetween(from: Date, to: Date, notBefore: Date, limit: number = 200): Promise<Payment[]> {
        const manager = await this.target();
        const rows = await manager.query(
            "SELECT * FROM payments WHERE status IN ('failed', 'canceled') AND flow <> 'direct' AND provider <> 'manual' AND provider_payment_id IS NOT NULL " +
            "AND created_date > ? AND updated_date > ? AND updated_date <= ? ORDER BY id DESC LIMIT ?", [new Date(notBefore.getTime() - 7 * 86_400_000), from, to, limit]);
        return rows.map((row: any) => Object.assign(new Payment(), row, { amount: Number(row.amount), amount_refunded: Number(row.amount_refunded) }));
    }

    /** The payments "unknown" (no clear answer of the provider), oldest first: the reconciliation asks their provider. */
    async unknownPayments(limit: number = 200): Promise<Payment[]> {
        const manager = await this.target();
        const rows = await manager.query("SELECT * FROM payments WHERE status = 'unknown' ORDER BY id LIMIT ?", [limit]);
        return rows.map((row: any) => Object.assign(new Payment(), row, { amount: Number(row.amount), amount_refunded: Number(row.amount_refunded) }));
    }

    /** Whether [userId] has a payment being verified (a new one could charge twice until it is known). */
    async hasUnknownPayment(userId: string): Promise<boolean> {
        const manager = await this.target();
        const rows = await manager.query("SELECT id FROM payments WHERE user_id = ? AND status = 'unknown' LIMIT 1", [userId]);
        return rows.length > 0;
    }

    /**
     * Pending payments created before [before] that nobody finished (abandoned checkouts). Manual
     * ones with a receipt waiting for an admin are not included, and "unknown" ones never are (only
     * the reconciliation decides them).
     */
    async abandonedBefore(before: Date, limit: number = 200): Promise<Payment[]> {
        const manager = await this.target();
        const rows = await manager.query(
            "SELECT * FROM payments p WHERE p.status IN ('pending', 'requires_action') AND p.created_date <= ? " +
            "AND NOT EXISTS (SELECT 1 FROM payment_proofs f WHERE f.payment_id = p.id AND f.status = 'submitted') ORDER BY p.id LIMIT ?",
            [before, limit]);
        return rows.map((row: any) => Object.assign(new Payment(), row, { amount: Number(row.amount), amount_refunded: Number(row.amount_refunded) }));
    }
}
