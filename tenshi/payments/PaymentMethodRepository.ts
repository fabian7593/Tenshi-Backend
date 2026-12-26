import { EntityManager } from "typeorm";
import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { PaymentMethod } from "tenshi/entity/PaymentMethod";

/*
    2.1x. The table payment_methods (see tenshi/entity/PaymentMethod.ts). Every read is by the billing owner (owner_id): the owner is the
    scope, the same way billing_details is read. Inside a transaction the rows of the owner are read FOR UPDATE, so two changes of the
    roles of the same owner wait for each other (the unique index owner_id + role is the last word).
*/

/** The order of the list: the principal, the backup, then the newest. */
const LIST_ORDER = "CASE `role` WHEN 'principal' THEN 0 WHEN 'backup' THEN 1 ELSE 2 END, `id` DESC";

/** The active methods of an owner, principal first (the locked one inside a transaction). */
const ACTIVE = `SELECT * FROM payment_methods WHERE owner_id = ? AND status = 'active' AND removed_at IS NULL ORDER BY ${LIST_ORDER}`;
const ACTIVE_LOCKED = `${ACTIVE} FOR UPDATE`;
/** The ones of an owner that are not removed, the ones being saved too. */
const NOT_REMOVED = `SELECT * FROM payment_methods WHERE owner_id = ? AND removed_at IS NULL ORDER BY ${LIST_ORDER} FOR UPDATE`;
/** One method of an owner that is not removed. */
const ONE = "SELECT * FROM payment_methods WHERE id = ? AND owner_id = ? AND removed_at IS NULL LIMIT 1";
const ONE_LOCKED = `${ONE} FOR UPDATE`;

export class PaymentMethodRepository extends GenericRepository {
    constructor() {
        super(PaymentMethod);
    }

    private async target(manager?: EntityManager): Promise<EntityManager> {
        return manager ?? this.getEntityManager();
    }

    /** The saved methods of [ownerId] (active, not removed), principal first; FOR UPDATE inside a transaction. */
    async activeOf(ownerId: string, manager?: EntityManager): Promise<PaymentMethod[]> {
        const target = await this.target(manager);
        const rows = await target.query(manager ? ACTIVE_LOCKED : ACTIVE, [ownerId]);
        return rows.map((row: any) => target.create(PaymentMethod, row));
    }

    /** The methods of [ownerId] that are not removed (pending or active), principal first, locked in the transaction [manager]. */
    async notRemovedOf(ownerId: string, manager: EntityManager): Promise<PaymentMethod[]> {
        const rows = await manager.query(NOT_REMOVED, [ownerId]);
        return rows.map((row: any) => manager.create(PaymentMethod, row));
    }

    /** One method of [ownerId] that is not removed (pending or active), or null; FOR UPDATE inside a transaction. */
    async findOf(ownerId: string, id: number, manager?: EntityManager): Promise<PaymentMethod | null> {
        const target = await this.target(manager);
        const rows = await target.query(manager ? ONE_LOCKED : ONE, [id, ownerId]);
        return rows.length > 0 ? target.create(PaymentMethod, rows[0]) : null;
    }

    /** The row started with the Idempotency-Key [key] ("<user id>:<key>"), removed or not. */
    async findByKey(key: string): Promise<PaymentMethod | null> {
        return (await this.getEntityManager()).findOne(PaymentMethod, { where: { idempotency_key: key } });
    }

    /** The customer at [provider] that the last method of [ownerId] has (Stripe cus_...), or null. */
    async customerRefOf(ownerId: string, provider: string): Promise<string | null> {
        const rows = await (await this.getEntityManager()).query(
            "SELECT provider_customer_ref FROM payment_methods WHERE owner_id = ? AND provider = ? AND provider_customer_ref IS NOT NULL ORDER BY id DESC LIMIT 1",
            [ownerId, provider]);
        return rows.length > 0 ? String(rows[0].provider_customer_ref) : null;
    }

    /** Whether a method that is not removed (of any owner) still holds [ref] at [provider], besides the row [exceptId]. */
    async refInUse(provider: string, ref: string, exceptId: number | null = null, manager?: EntityManager): Promise<boolean> {
        const rows = await (await this.target(manager)).query(
            "SELECT id FROM payment_methods WHERE provider = ? AND provider_ref = ? AND status = 'active' AND removed_at IS NULL AND id <> ? LIMIT 1",
            [provider, ref, exceptId ?? 0]);
        return rows.length > 0;
    }

    /** Keeps the card a provider told of a method saved without it (only these columns: its role is not touched). */
    async describe(id: number, card: Pick<PaymentMethod, "type" | "brand" | "last4" | "wallet" | "exp_month" | "exp_year">): Promise<void> {
        const target = await this.target();
        await target.query("UPDATE payment_methods SET type = ?, brand = ?, last4 = ?, wallet = ?, exp_month = ?, exp_year = ? WHERE id = ? AND brand IS NULL AND last4 IS NULL",
            [card.type, card.brand, card.last4, card.wallet, card.exp_month, card.exp_year, id]);
    }

    async saveMethod(method: Partial<PaymentMethod>, manager?: EntityManager): Promise<PaymentMethod> {
        const target = await this.target(manager);
        return target.save(PaymentMethod, target.create(PaymentMethod, method));
    }

    /** Every row of [userId], as owner (single mode) or as who added it (privacy: export and erase). */
    async ofPerson(userId: string, manager?: EntityManager): Promise<PaymentMethod[]> {
        const target = await this.target(manager);
        const rows = await target.query("SELECT * FROM payment_methods WHERE owner_id = ? OR user_id = ? ORDER BY id", [userId, userId]);
        return rows.map((row: any) => target.create(PaymentMethod, row));
    }
}
