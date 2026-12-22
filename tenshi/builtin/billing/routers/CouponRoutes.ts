import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import CouponDTO from "@TenshiJS/builtin/billing/dtos/CouponDTO";
import CouponController from "@TenshiJS/builtin/billing/controllers/CouponController";
import { COUPON_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { COUPON_CREATE_BODY, COUPON_EDIT_BODY } from "@TenshiJS/builtin/billing/BillingSchemas";

/** Permission module of the admin routes of the coupons: coupon.get_all, coupon.create... */
export const COUPON_MODULE = "COUPON";

/**
 * The coupons of the platform (; made with the generator of automation/, then adapted: no
 * bulk routes). Every change is audited (coupon.created, coupon.updated, coupon.archived, coupon.deleted).
 *
 *   GET    /coupon/get_all          every coupon                                             (coupon.get_all)
 *   GET    /coupon/get?id=          one coupon                                               (coupon.get_by_id)
 *   POST   /coupon/add              { code, name, discount_type: percent | amount, percent_off? | amount_off (+ currency?, the project's),
 *                                     duration?: once | repeating | forever, duration_periods?, max_redemptions?,
 *                                     max_per_owner?, expires_at?, applies_to_plans?: [codes], applies_to_prices?: [ids] }  (coupon.create)
 *   PUT    /coupon/edit?id=         name, limits, dates and targets (what it takes off never changes)   (coupon.update)
 *   POST   /coupon/archive?id=      it cannot be redeemed any more                           (coupon.update)
 *   DELETE /coupon/delete?id=       only a coupon nobody redeemed                            (coupon.delete)
 *
 * The owners redeem them with POST /me/coupons/redeem (BillingRoutes.ts).
 */
class CouponRoutes extends GenericRoutes {

    constructor() {
        super(new CouponController(), "/coupon");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setAdapter(new CouponDTO(req)).setMethod(method).isValidateRole(COUPON_MODULE).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as CouponController;

        this.router.get(`${base}/get_all`, (req: Request, res: Response) => controller().list(this.handler(req, res, "getCoupons")));
        this.describe("get", `${base}/get_all`, { summary: "Every coupon", paged: true, list: COUPON_LIST });
        this.router.get(`${base}/get`, (req: Request, res: Response) => controller().getOne(this.handler(req, res, "getCouponById")));
        this.describe("post", `${base}/add`, { summary: "Create a coupon", body: COUPON_CREATE_BODY,
            description: "An amount coupon takes amount_off of the currency of the project (PAYMENTS.CURRENCY, billing.currency of GET /app/capabilities): currency may be left out, " +
                "and another one answers 400 with data.errors (currency, invalid, params.currency).",
            example: { code: "WELCOME10", name: "Welcome 10 %", discount_type: "percent", percent_off: 10, duration: "once", max_redemptions: 100 } });
        this.describe("put", `${base}/edit`, { summary: "Edit a coupon (the name, the limits, the dates and the targets)", body: COUPON_EDIT_BODY, example: { name: "Welcome 10 %", max_redemptions: 200 } });
        this.router.post(`${base}/add`, (req: Request, res: Response) => controller().create(this.handler(req, res, "insertCoupon")));
        this.router.put(`${base}/edit`, (req: Request, res: Response) => controller().update(this.handler(req, res, "updateCoupon")));
        this.router.post(`${base}/archive`, (req: Request, res: Response) => controller().archive(this.handler(req, res, "archiveCoupon")));
        this.describe("post", `${base}/archive`, { noBody: true, summary: "Stop redeeming a coupon (the redemptions it has stay)" });
        this.router.delete(`${base}/delete`, (req: Request, res: Response) => controller().remove(this.handler(req, res, "deleteCoupon")));
    }
}

export default CouponRoutes;
