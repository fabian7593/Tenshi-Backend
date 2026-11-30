import { EntityManager } from "typeorm";
import { Coupon } from "@TenshiJS/entity/Coupon";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { BillingRuleError } from "@TenshiJS/builtin/billing/validations/PlanValidations";
import { CouponInput } from "@TenshiJS/builtin/billing/validations/CouponValidations";

/*
    The admin side of the coupons. Every change is one transaction and an event the audit
    always writes (coupon.created, coupon.archived...). A coupon that was redeemed is never deleted
    (archive it: it cannot be redeemed any more, and the redemptions it has keep their discount).
*/

export class CouponAdminService {

    private async lock(manager: EntityManager, id: number): Promise<Coupon> {
        const rows = await manager.query("SELECT * FROM coupons WHERE id = ? AND is_deleted = 0 FOR UPDATE", [id]);
        if (rows.length === 0) throw new BillingRuleError("not_found", "The coupon does not exist");
        return Object.assign(new Coupon(), rows[0]);
    }

    async find(id: number): Promise<Coupon> {
        return withTransaction(manager => this.lock(manager, id));
    }

    async list(): Promise<Coupon[]> {
        return withTransaction(async (manager) => (await manager.query("SELECT * FROM coupons WHERE is_deleted = 0 ORDER BY id DESC"))
            .map((row: any) => Object.assign(new Coupon(), row)));
    }

    async create(input: CouponInput, context: EventContext): Promise<number> {
        return withTransaction(async (manager) => {
            if ((await manager.query("SELECT id FROM coupons WHERE code = ?", [input.code])).length > 0) {
                throw new BillingRuleError("code_taken", `There is already a coupon with the code "${input.code}" (also an archived or deleted one)`);
            }
            const coupon = await manager.save(Coupon, Object.assign(new Coupon(), { max_per_owner: 1, ...input, status: "active", redeemed_count: 0 }));
            await eventBus.publish("coupon.created", { id: coupon.id, code: coupon.code, changes: { ...input }, context });
            return coupon.id;
        });
    }

    /** The name, the limits, the dates and the targets (what it takes off never changes). */
    async update(id: number, input: CouponInput, context: EventContext): Promise<void> {
        await withTransaction(async (manager) => {
            const coupon = await this.lock(manager, id);
            await manager.save(Coupon, Object.assign(coupon, input));
            await eventBus.publish("coupon.updated", { id, code: coupon.code, changes: { ...input }, context });
        });
    }

    async archive(id: number, context: EventContext): Promise<void> {
        await withTransaction(async (manager) => {
            const coupon = await this.lock(manager, id);
            if (coupon.status === "archived") throw new BillingRuleError("invalid", "The coupon is already archived");
            await manager.query("UPDATE coupons SET status = 'archived' WHERE id = ?", [id]);
            await eventBus.publish("coupon.archived", { id, code: coupon.code, changes: { status: "archived" }, context });
        });
    }

    async remove(id: number, context: EventContext): Promise<void> {
        await withTransaction(async (manager) => {
            const coupon = await this.lock(manager, id);
            if (Number(coupon.redeemed_count) > 0) {
                throw new BillingRuleError("in_use", "This coupon was already redeemed: archive it (POST /coupon/archive?id=) instead");
            }
            await manager.query("UPDATE coupons SET is_deleted = 1 WHERE id = ?", [id]);
            await eventBus.publish("coupon.deleted", { id, code: coupon.code, changes: { is_deleted: true }, context });
        });
    }
}
