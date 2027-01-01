import { EntityManager } from "typeorm";
import { Coupon, CouponRedemption } from "tenshi/entity/Coupon";
import { EventContext } from "tenshi/events/TenshiEvents";
import { systemContext } from "tenshi/events/EventContext";
import { eventBus } from "tenshi/events/EventBus";
import { withTransaction } from "tenshi/persistance/Transaction";
import { managerInCourse } from "tenshi/persistance/TransactionScope";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { isDuplicateKeyError } from "tenshi/queue/JobRepository";
import { CatalogPlan, CatalogPrice } from "tenshi/billing/PlanCatalog";
import { planCatalog } from "tenshi/billing/Plans";
import { BillingOwner } from "tenshi/billing/BillingOwner";
import { chargedSeats, periodTotal } from "tenshi/billing/SeatPricing";
import { RuleError } from "@TenshiJS/errors/RuleError";

/*
    The coupons: an owner redeems one, and its next charges are discounted.

        redeem(owner, "WELCOME10", idempotencyKey)   once per Idempotency-Key (the same key answers the
                                                     same redemption; another body with it: 422)
        discountFor(owner, plan, price, quantity)    the discount of its active redemption, if any (over the total of the period)

    The total limit (max_redemptions) holds with requests at the same moment: the coupon row is
    locked (SELECT ... FOR UPDATE) while redeemed_count is checked and increased, so with 10
    redemptions at once and 3 places exactly 3 enter. The limit per owner (max_per_owner) is checked
    inside the same lock.

    The discount of a charge, in minor units (integers): percent = floor(amount x percent_off / 100)
    (rounded down: the customer never pays a fraction); amount = amount_off of the same currency, at
    most the whole amount. Each charge with a discount uses it once (SubscriptionService.useCoupon):
    "once" = 1 charge, "repeating" = duration_periods charges, "forever" = every charge.
*/

/** Why a redemption was refused (the message is safe to show). */
export class CouponError extends RuleError<"not_found" | "not_redeemable" | "limit_reached" | "not_applicable" | "idempotency_key_reused"> {}

/** What a coupon would do to the first charge of a price or a pack (GET /me/coupons/quote). Nothing is saved. */
export interface CouponQuote {
    code: string;
    currency: string;
    /** The price before the coupon, in minor units (of a per-seat price: the total of its seats) */
    price: number;
    /** 2.1r: the seats of a per-seat price, or null */
    quantity: number | null;
    /** What the coupon takes off the first charge, in minor units */
    discount_amount: number;
    /** What the first charge is: price minus discount_amount */
    total: number;
    discount: {
        type: "percent" | "amount";
        percent_off: number | null;
        amount_off: number | null;
        /** once, repeating or forever */
        duration: string;
        /** How many charges the discount lasts (1 = once, null = forever) */
        charges: number | null;
    };
}

/** What a coupon of the owner takes off a charge. */
export interface CouponDiscount {
    /** The redemption that counts one use when the charge succeeds; null: the coupon is not redeemed yet (a quote) */
    redemptionId: number | null;
    code: string;
    discount: number;
}

/** One use of a redeemed coupon (the last one marks it "used"); a coupon "forever" (uses_left null) has no count. */
export async function useCouponRedemption(redemptionId: number, manager: EntityManager): Promise<void> {
    await manager.query("UPDATE coupon_redemptions SET status = IF(uses_left <= 1, 'used', status), uses_left = uses_left - 1 " +
        "WHERE id = ? AND uses_left IS NOT NULL AND uses_left > 0", [redemptionId]);
}

/** A JSON list of a coupon column (null or broken = empty: it applies to everything). */
export function listOf(text: string | null | undefined): Array<string | number> {
    try {
        const value = text ? JSON.parse(text) : [];
        return Array.isArray(value) ? value : [];
    } catch {
        return [];
    }
}

/** The discount of [coupon] on a charge of [amount] in [currency] (0 when it does not apply). */
export function couponDiscount(coupon: Pick<Coupon, "discount_type" | "percent_off" | "amount_off" | "currency">, amount: number, currency: string): number {
    if (coupon.discount_type === "percent") {
        return Number((BigInt(amount) * BigInt(Math.min(100, Number(coupon.percent_off ?? 0)))) / 100n);
    }
    if (coupon.currency !== currency) return 0;
    return Math.min(amount, Number(coupon.amount_off ?? 0));
}

/** Whether [coupon] applies to [plan] and [price] (empty lists = every plan / price). */
export function couponApplies(coupon: Coupon, plan: CatalogPlan, price: CatalogPrice): boolean {
    const plans = listOf(coupon.applies_to_plans).map(String);
    const prices = listOf(coupon.applies_to_prices).map(Number);
    return (plans.length === 0 || plans.includes(plan.code)) && (prices.length === 0 || prices.includes(price.id));
}

/** A pack of credits has no plan or price: only a coupon that is not limited to plans or prices applies to it. */
export function couponAppliesToPack(coupon: Coupon): boolean {
    return listOf(coupon.applies_to_plans).length === 0 && listOf(coupon.applies_to_prices).length === 0;
}

/** The codes of the plans [coupon] is for (of its plans, and of its prices), or null: it is for every plan and for the packs of credits. */
export async function plansOfCoupon(coupon: Coupon): Promise<string[] | null> {
    if (couponAppliesToPack(coupon)) return null;
    const plans = listOf(coupon.applies_to_plans).map(String);
    const prices = listOf(coupon.applies_to_prices).map(Number);
    if (prices.length === 0) return plans;
    const { byId } = await planCatalog();
    const ofPrices = [...byId.values()].filter(plan => plan.prices.some(price => prices.includes(price.id))).map(plan => plan.code);
    return plans.length === 0 ? ofPrices : ofPrices.filter(code => plans.includes(code));
}

export class CouponService {

    private async manager(): Promise<EntityManager> {
        return (await Database.getInstance()).manager;
    }

    /**
     * [owner] redeems the coupon [code] (once per [idempotencyKey]; [hash] is the request hash).
     * created false = the same key was used before: the first redemption.
     */
    async redeem(owner: BillingOwner, code: string, idempotencyKey: string, hash: string,
                 context: EventContext = systemContext()): Promise<{ redemption: CouponRedemption; coupon: Coupon; created: boolean }> {
        const key = `${owner.ownerId}:${idempotencyKey}`.slice(0, 150);
        const previous = await (await this.manager()).findOne(CouponRedemption, { where: { idempotency_key: key } });
        if (previous) return this.sameRequest(previous, hash);
        try {
            return await withTransaction(async (manager) => {
                const rows = await manager.query("SELECT * FROM coupons WHERE code = ? AND is_deleted = 0 FOR UPDATE", [String(code).trim().toUpperCase()]);
                if (rows.length === 0) throw new CouponError("not_found", "The coupon does not exist");
                const coupon: Coupon = Object.assign(new Coupon(), rows[0]);
                const held = await this.heldInstead(coupon, owner, manager);
                if (held !== null) return { redemption: held, coupon, created: false };
                const redemption = await manager.save(CouponRedemption, Object.assign(new CouponRedemption(), {
                    coupon_id: coupon.id, owner_id: owner.ownerId, tenant_id: owner.tenantId, user_id: owner.userId,
                    uses_left: coupon.duration === "forever" ? null : coupon.duration === "repeating" ? Number(coupon.duration_periods ?? 1) : 1,
                    status: "active", idempotency_key: key, request_hash: hash,
                }));
                await manager.query("UPDATE coupons SET redeemed_count = redeemed_count + 1 WHERE id = ?", [coupon.id]);
                await eventBus.publish("coupon.redeemed", { couponId: coupon.id, code: coupon.code, redemptionId: redemption.id, ownerId: owner.ownerId,
                                                            userId: owner.userId, organizationId: owner.tenantId, context });
                return { redemption, coupon, created: true };
            });
        } catch (error) {
            // Two requests with the same key at the same moment: the second one answers the first redemption
            if (!isDuplicateKeyError(error)) throw error;
            const raced = await (await this.manager()).findOne(CouponRedemption, { where: { idempotency_key: key } });
            if (!raced) throw error;
            return this.sameRequest(raced, hash);
        }
    }

    private async sameRequest(redemption: CouponRedemption, hash: string): Promise<{ redemption: CouponRedemption; coupon: Coupon; created: boolean }> {
        if (redemption.request_hash && redemption.request_hash !== hash) {
            throw new CouponError("idempotency_key_reused", "This Idempotency-Key was already used with a different request");
        }
        const coupon = (await (await this.manager()).findOne(Coupon, { where: { id: redemption.coupon_id } })) as Coupon;
        return { redemption, coupon, created: false };
    }

    /** Refuses [coupon] when [owner] cannot redeem it now: archived, expired, or used up (in total, or by this owner). */
    private async assertRedeemable(coupon: Coupon, owner: BillingOwner, manager: EntityManager): Promise<void> {
        if (coupon.status !== "active" || (coupon.expires_at && new Date(coupon.expires_at) <= new Date())) {
            throw new CouponError("not_redeemable", "The coupon is no longer valid (archived or expired)");
        }
        if (coupon.max_redemptions !== null && Number(coupon.redeemed_count) >= Number(coupon.max_redemptions)) {
            throw new CouponError("limit_reached", "The coupon has no redemptions left");
        }
        const [{ used }] = await manager.query("SELECT COUNT(*) AS used FROM coupon_redemptions WHERE coupon_id = ? AND owner_id = ?", [coupon.id, owner.ownerId]);
        if (Number(used) >= Number(coupon.max_per_owner)) {
            throw new CouponError("limit_reached", "You already redeemed this coupon as many times as it allows");
        }
    }

    /**
     * [owner] types again a coupon it redeemed and has not used yet (the payment of that purchase failed, and it pays again): where the
     * limit would refuse it, that same redemption is the answer, counted once. null: it may be redeemed now. Any other refusal is thrown.
     */
    private async heldInstead(coupon: Coupon, owner: BillingOwner, manager: EntityManager): Promise<CouponRedemption | null> {
        try {
            await this.assertRedeemable(coupon, owner, manager);
            return null;
        } catch (error) {
            const held = error instanceof CouponError && error.code === "limit_reached" ? await this.heldOf(coupon.id, owner.ownerId, manager) : null;
            if (held === null) throw error;
            return held;
        }
    }

    /** The redemption of [couponId] that [ownerId] holds with uses left (the oldest), or null. */
    private async heldOf(couponId: number, ownerId: string, manager: EntityManager): Promise<CouponRedemption | null> {
        const rows: Array<{ id: number }> = await manager.query(
            "SELECT id FROM coupon_redemptions WHERE coupon_id = ? AND owner_id = ? AND status = 'active' AND is_deleted = 0 AND (uses_left IS NULL OR uses_left > 0) ORDER BY id LIMIT 1",
            [couponId, ownerId]);
        return rows.length === 0 ? null : manager.findOne(CouponRedemption, { where: { id: rows[0].id } });
    }

    /** The coupon [code] when [owner] could redeem it now, with no side effect; otherwise the error redeem() would answer. */
    private async redeemable(owner: BillingOwner, code: string): Promise<Coupon> {
        const manager = await this.manager();
        const coupon = await manager.findOne(Coupon, { where: { code: String(code).trim().toUpperCase(), is_deleted: false } });
        if (!coupon) throw new CouponError("not_found", "The coupon does not exist");
        await this.heldInstead(coupon, owner, manager);
        return coupon;
    }

    /** The active redemptions of an owner, newest first (its own only). */
    async redemptionsOf(ownerId: string): Promise<Array<{ redemption: CouponRedemption; coupon: Coupon | null }>> {
        const manager = managerInCourse(await Database.getInstance());
        const redemptions = await manager.find(CouponRedemption, { where: { owner_id: ownerId, is_deleted: false }, order: { id: "DESC" } });
        const result = [];
        for (const redemption of redemptions) {
            result.push({ redemption, coupon: await manager.findOne(Coupon, { where: { id: redemption.coupon_id } }) });
        }
        return result;
    }

    /**
     * What the coupon [code] would do to the first charge of [target] for [owner], with NO side effect (nothing is locked, saved or
     * counted: redeemed_count does not change). It refuses with the same codes as redeem() for a missing, archived, expired or used
     * up coupon, and with "not_applicable" when the coupon does not apply to what is bought (another plan or price, a pack when it
     * is limited to plans, an amount in another currency, or a discount that would leave nothing to charge on a pack).
     */
    async quote(owner: BillingOwner, code: string,
                target: { kind: "price"; plan: CatalogPlan; price: CatalogPrice; quantity: number | null } | { kind: "pack"; amount: number; currency: string }): Promise<CouponQuote> {
        const coupon = await this.redeemable(owner, code);
        const amount = target.kind === "price" ? periodTotal(target.price, target.quantity) : target.amount;
        const currency = target.kind === "price" ? target.price.currency : target.currency;
        const applies = target.kind === "price" ? couponApplies(coupon, target.plan, target.price) : couponAppliesToPack(coupon);
        const discount = applies ? couponDiscount(coupon, amount, currency) : 0;
        if (discount <= 0 || (target.kind === "pack" && discount >= amount)) {
            throw new CouponError("not_applicable", "The coupon does not apply to this purchase");
        }
        return {
            code: coupon.code, currency, price: amount, quantity: target.kind === "price" ? chargedSeats(target.price, target.quantity) : null, discount_amount: discount, total: amount - discount,
            discount: {
                type: coupon.discount_type === "percent" ? "percent" : "amount",
                percent_off: coupon.discount_type === "percent" ? Number(coupon.percent_off ?? 0) : null,
                amount_off: coupon.discount_type === "percent" ? null : Number(coupon.amount_off ?? 0),
                duration: coupon.duration,
                charges: coupon.duration === "forever" ? null : coupon.duration === "repeating" ? Number(coupon.duration_periods ?? 1) : 1,
            },
        };
    }

    /**
     * The discount of the first active redemption of [ownerId] on a pack of credits of [amount] (a coupon limited to plans or prices
     * never applies to a pack, and a discount that leaves nothing to charge is skipped): { redemptionId, code, discount }, or null.
     */
    async discountForPack(ownerId: string, amount: number, currency: string): Promise<CouponDiscount | null> {
        for (const { redemption, coupon } of [...(await this.redemptionsOf(ownerId))].reverse()) {
            if (!coupon || redemption.status !== "active" || (redemption.uses_left !== null && Number(redemption.uses_left) <= 0)) continue;
            if (!couponAppliesToPack(coupon)) continue;
            const discount = couponDiscount(coupon, amount, currency);
            if (discount > 0 && discount < amount) return { redemptionId: redemption.id, code: coupon.code, discount };
        }
        return null;
    }

    /**
     * The discount of the first active redemption of [ownerId] that applies to [plan] and [price]
     * (the oldest first): { redemptionId, code, discount }, or null. It is calculated over the total of the period ([quantity]: the seats of a
     * per-seat price, null for the others), so an amount is taken off once, not once per seat.
     */
    async discountFor(ownerId: string, plan: CatalogPlan, price: CatalogPrice, quantity: number | null): Promise<CouponDiscount | null> {
        for (const { redemption, coupon } of [...(await this.redemptionsOf(ownerId))].reverse()) {
            if (!coupon || redemption.status !== "active" || (redemption.uses_left !== null && Number(redemption.uses_left) <= 0)) continue;
            if (!couponApplies(coupon, plan, price)) continue;
            const discount = couponDiscount(coupon, periodTotal(price, quantity), price.currency);
            if (discount > 0) return { redemptionId: redemption.id, code: coupon.code, discount };
        }
        return null;
    }

    /**
     * The same as discountFor if [owner] redeemed [code] first, which is what a purchase with coupon_code does, with no side effect: the coupons
     * it already has go first, and one that does not apply takes nothing off. A code that cannot be redeemed is refused like redeem() does.
     */
    async discountWith(owner: BillingOwner, code: string, plan: CatalogPlan, price: CatalogPrice, quantity: number | null): Promise<CouponDiscount | null> {
        const coupon = await this.redeemable(owner, code);
        const before = await this.discountFor(owner.ownerId, plan, price, quantity);
        if (before || !couponApplies(coupon, plan, price)) return before;
        const discount = couponDiscount(coupon, periodTotal(price, quantity), price.currency);
        return discount > 0 ? { redemptionId: null, code: coupon.code, discount } : null;
    }
}
