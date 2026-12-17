import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import CreditActionPriceDTO from "@TenshiJS/builtin/credits/dtos/CreditActionPriceDTO";
import CreditActionPriceController from "@TenshiJS/builtin/credits/controllers/CreditActionPriceController";
import { CREDIT_ACTION_PRICE, CREDIT_ACTION_PRICE_EDIT_BODY, CREDIT_ACTION_PRICES } from "@TenshiJS/builtin/credits/CreditSchemas";

/** Permission module of the admin routes of the prices of the actions: credit_action_price.get_all, .get_by_id, .update (platform). */
export const CREDIT_ACTION_PRICE_MODULE = "CREDIT_ACTION_PRICE";

const PRICE_EXAMPLE = {
    id: 1, code: "product_description", name: "Write a product description", description: "The AI writes the text of a product for your store",
    translations: { es: { name: "Escribir la descripción de un producto", description: "La IA escribe el texto de un producto para tu tienda" } }, credits: 5, is_active: true, declared: true,
    created_date: "2026-01-01T00:00:00.000Z", updated_date: "2026-01-01T00:00:00.000Z",
};

/**
 * 2.1p.2: what each action of the application costs in credits (the code declares it with declareCreditAction and charges it with
 * spendCredits; the start adds its row once). Like ai_credit_rate, but the platform only edits: an action exists while the code
 * charges it, so there is no add nor delete. Every edit is audited (credit_action_price.updated) and used by the next charge.
 *
 *   GET /credit_action_price/get_all    every action with its price              (credit_action_price.get_all)
 *   GET /credit_action_price/get?id=    one                                       (credit_action_price.get_by_id)
 *   PUT /credit_action_price/edit?id=   { credits?, name?, description?, translations?, is_active? }   (credit_action_price.update)
 */
class CreditActionPriceRoutes extends GenericRoutes {

    constructor() {
        super(new CreditActionPriceController(), "/credit_action_price");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setAdapter(new CreditActionPriceDTO(req)).setMethod(method).isValidateRole(CREDIT_ACTION_PRICE_MODULE).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as CreditActionPriceController;

        this.router.get(`${base}/get_all`, (req: Request, res: Response) => controller().list(this.handler(req, res, "getCreditActionPrices")));
        this.router.get(`${base}/get`, (req: Request, res: Response) => controller().getOne(this.handler(req, res, "getCreditActionPriceById")));
        this.router.put(`${base}/edit`, (req: Request, res: Response) => controller().update(this.handler(req, res, "updateCreditActionPrice")));
        this.describe("get", `${base}/get_all`, { summary: "Every action that costs credits, with its price (admin)", response: CREDIT_ACTION_PRICES, responseExample: [PRICE_EXAMPLE] });
        this.describe("get", `${base}/get`, { summary: "The price of one action (admin)", response: CREDIT_ACTION_PRICE, responseExample: PRICE_EXAMPLE });
        this.describe("put", `${base}/edit`, {
            summary: "Change the price, the texts or whether an action is active (its code never changes)",
            description: "The next charge of the action uses the new price, in every process. is_active false makes the action free (nothing is reserved nor charged). " +
                "A charge that is already reserved keeps the price it reserved.",
            body: CREDIT_ACTION_PRICE_EDIT_BODY, example: { credits: 8, name: "Write a product description" },
            response: CREDIT_ACTION_PRICE, responseExample: { ...PRICE_EXAMPLE, credits: 8 },
        });
    }
}

export default CreditActionPriceRoutes;
