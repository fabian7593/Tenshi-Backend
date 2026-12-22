import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import CreditPackDTO from "@TenshiJS/builtin/credits/dtos/CreditPackDTO";
import CreditPackController from "@TenshiJS/builtin/credits/controllers/CreditPackController";
import { CREDIT_PACK_ADMIN, CREDIT_PACK_CREATE_BODY, CREDIT_PACK_EDIT_BODY } from "@TenshiJS/builtin/credits/CreditSchemas";

/** Permission module of the admin routes of the packs: credit_pack.get_all, credit_pack.create... */
export const CREDIT_PACK_MODULE = "CREDIT_PACK";

const PACK_EXAMPLE = {
    id: 1, name: "500 credits", translations: { es: { name: "500 créditos" }, ja: { name: "500 クレジット" } }, credits: 500, price: 1500, currency: "USD",
    is_active: true, sort_order: 1, created_date: "2026-01-01T00:00:00.000Z", updated_date: "2026-01-01T00:00:00.000Z",
};

/**
 * The packs of AI credits sold with a one-time payment (; made with the generator of
 * automation/, then adapted: no bulk routes, every change audited: credit_pack.created, .updated, .deleted).
 *
 *   GET    /credit_pack/get_all     every pack                                        (credit_pack.get_all)
 *   GET    /credit_pack/get?id=     one pack                                          (credit_pack.get_by_id)
 *   POST   /credit_pack/add         { name, translations?, credits, price (minor units), currency, is_active?, sort_order? }  (credit_pack.create)
 *   PUT    /credit_pack/edit?id=    { name?, translations?, is_active?, sort_order? } (what it sells never changes)  (credit_pack.update)
 *   DELETE /credit_pack/delete?id=  logical (the payments that bought it keep it)     (credit_pack.delete)
 *
 * The users buy them with POST /me/credits/packs/:id/purchase (CreditRoutes.ts).
 */
class CreditPackRoutes extends GenericRoutes {

    constructor() {
        super(new CreditPackController(), "/credit_pack");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setAdapter(new CreditPackDTO(req)).setMethod(method).isValidateRole(CREDIT_PACK_MODULE).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as CreditPackController;

        this.router.get(`${base}/get_all`, (req: Request, res: Response) => controller().list(this.handler(req, res, "getCreditPacks")));
        this.router.get(`${base}/get`, (req: Request, res: Response) => controller().getOne(this.handler(req, res, "getCreditPackById")));
        this.router.post(`${base}/add`, (req: Request, res: Response) => controller().create(this.handler(req, res, "insertCreditPack")));
        this.router.put(`${base}/edit`, (req: Request, res: Response) => controller().update(this.handler(req, res, "updateCreditPack")));
        this.describe("get", `${base}/get_all`, { summary: "Every pack of credits, also the ones off sale (admin)", response: { type: "array", items: CREDIT_PACK_ADMIN }, responseExample: [PACK_EXAMPLE] });
        this.describe("get", `${base}/get`, { summary: "One pack of credits (admin)", response: CREDIT_PACK_ADMIN, responseExample: PACK_EXAMPLE });
        this.describe("post", `${base}/add`, {
            summary: "Create a pack of credits for sale", body: CREDIT_PACK_CREATE_BODY,
            description: "The price is in the currency of the project (PAYMENTS.CURRENCY, billing.currency of GET /app/capabilities): currency may be left out, " +
                "and another one answers 400 with data.errors (currency, invalid, params.currency).",
            example: { name: "500 credits", translations: PACK_EXAMPLE.translations, credits: 500, price: 1500, is_active: true, sort_order: 1 },
            response: CREDIT_PACK_ADMIN, responseExample: PACK_EXAMPLE,
        });
        this.describe("put", `${base}/edit`, {
            summary: "Edit a pack (its credits, price and currency never change: deactivate it and create another)", body: CREDIT_PACK_EDIT_BODY,
            example: { translations: { es: { name: "500 créditos" } } }, response: CREDIT_PACK_ADMIN, responseExample: PACK_EXAMPLE,
        });
        this.router.delete(`${base}/delete`, (req: Request, res: Response) => controller().remove(this.handler(req, res, "deleteCreditPack")));
    }
}

export default CreditPackRoutes;
