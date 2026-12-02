import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import CreditController from "@TenshiJS/builtin/credits/controllers/CreditController";
import { IDEMPOTENCY_KEY_HEADERS } from "@TenshiJS/openapi/RouteRegistry";
import { CREDIT_LEDGER_LIST } from "@TenshiJS/generics/CoreListSpecs";

/** Who sees the wallet of any owner, and who adjusts it (the admin gets them). */
export const CREDITS_READ_PERMISSION = "credits.read";
export const CREDITS_ADJUST_PERMISSION = "credits.adjust";

/**
 * The AI credits. In multi-tenant mode the routes /me/* are of the active organization.
 *
 *   GET  /me/credits                          { owner, balance, reserved, available, expiring_soon: [{ credits, expires_at }] }
 *   GET  /me/credits/history?page=&size=      the ledger, newest first
 *   GET  /me/credits/packs                    the packs on sale
 *   POST /me/credits/packs/:id/purchase { provider?, flow?, payment_method_token?, manual_method? }   (Idempotency-Key)
 *                                             { payment, next_action }: the credits come when the payment succeeds
 *                                             (multi-tenant: organization.billing)
 *   GET  /credits/wallets/:ownerType/:ownerId?page=&size=        admin (credits.read): a wallet and its ledger
 *   POST /credits/wallets/:ownerType/:ownerId/adjust { amount, reason }   admin (credits.adjust, Idempotency-Key):
 *                                             a new row "adjust" (the ledger is never edited), always audited
 *   (ownerType: "user" or "organization")
 *
 * The ledger has no route that edits or deletes a row, on purpose.
 */
class CreditRoutes extends GenericRoutes {
    constructor() {
        super(new CreditController(), "/credits");
    }

    private handler(req: Request, res: Response, method: string, permission: string | null = null): RequestHandler {
        const builder = new RequestHandlerBuilder(res, req).setMethod(method);
        if (permission) builder.requirePermission(permission);
        return builder.build();
    }

    protected initializeRoutes() {
        const controller = () => this.getController() as CreditController;
        const admin = `${this.getRouterName()}/wallets/:ownerType/:ownerId`;

        this.router.get("/me/credits", (req: Request, res: Response) => controller().myCredits(this.handler(req, res, "getMyCredits")));
        this.router.get("/me/credits/history", (req: Request, res: Response) => controller().myHistory(this.handler(req, res, "getMyCreditHistory")));
        this.describe("get", "/me/credits/history", { summary: "My AI credit ledger, the newest first", list: CREDIT_LEDGER_LIST });
        this.router.get("/me/credits/packs", (req: Request, res: Response) => controller().packsOnSale(this.handler(req, res, "getCreditPacksOnSale")));
        this.router.post("/me/credits/packs/:id/purchase", (req: Request, res: Response) => controller().purchase(this.handler(req, res, "purchaseCreditPack")));

        this.router.get(admin, (req: Request, res: Response) => controller().wallet(this.handler(req, res, "getCreditWallet", CREDITS_READ_PERMISSION)));
        this.router.post(`${admin}/adjust`, (req: Request, res: Response) => controller().adjust(this.handler(req, res, "adjustCredits", CREDITS_ADJUST_PERMISSION)));

        // What the controller reads from the body, and the header that stops a second purchase or adjustment
        this.describe("post", "/me/credits/packs/:id/purchase", {
            summary: "Buy a pack of AI credits",
            headers: IDEMPOTENCY_KEY_HEADERS,
            body: { type: "object", properties: { provider: { type: "string" }, flow: { type: "string" }, payment_method_token: { type: "string" }, manual_method: { type: "string" } } },
            example: { provider: "{{payment_provider}}", flow: "direct", payment_method_token: "{{payment_method_token}}" },
        });
        this.describe("post", `${admin}/adjust`, {
            summary: "Add or remove credits by hand (a new row of the ledger, audited)",
            headers: IDEMPOTENCY_KEY_HEADERS,
            body: { type: "object", required: ["amount", "reason"], properties: { amount: { type: "integer" }, reason: { type: "string" } } },
            example: { amount: 100, reason: "goodwill" },
        });
    }
}

export default CreditRoutes;
