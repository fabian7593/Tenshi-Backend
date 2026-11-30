import { Coupon } from "@TenshiJS/entity/Coupon";
import { Request, IAdapterFromBody } from "@TenshiJS/modules/index";
import { listOf } from "@TenshiJS/billing/CouponService";

/**
 * The coupon as the admin routes answer it (made with the generator of automation/, then adapted:
 * the body is checked by CouponValidations; redeemed_count, status and the dates are the server's).
 */
export default class CouponDTO implements IAdapterFromBody {
    req: Request;

    constructor(req: Request) {
        this.req = req;
    }

    // POST and PUT: the body as it came (parseCouponBody checks every field)
    entityFromPostBody(): Coupon {
        return Object.assign(new Coupon(), this.req.body ?? {});
    }

    entityFromPutBody(): Coupon {
        return Object.assign(new Coupon(), this.req.body ?? {});
    }

    // GET
    entityToResponse(entity: Coupon): any {
        return {
            id: entity.id,
            code: entity.code,
            name: entity.name,
            discount_type: entity.discount_type,
            percent_off: entity.percent_off,
            amount_off: entity.amount_off === null || entity.amount_off === undefined ? null : Number(entity.amount_off),
            currency: entity.currency,
            duration: entity.duration,
            duration_periods: entity.duration_periods,
            max_redemptions: entity.max_redemptions,
            redeemed_count: Number(entity.redeemed_count),
            max_per_owner: entity.max_per_owner,
            expires_at: entity.expires_at,
            applies_to_plans: listOf(entity.applies_to_plans),
            applies_to_prices: listOf(entity.applies_to_prices),
            status: entity.status,
            created_date: entity.created_date,
            updated_date: entity.updated_date,
        };
    }

    entitiesToResponse(entities: Coupon[] | null): any[] {
        if (!entities) return [];
        return entities.map(entity => this.entityToResponse(entity));
    }
}
