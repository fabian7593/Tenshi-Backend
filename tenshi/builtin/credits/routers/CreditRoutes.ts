import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import CreditController from "@TenshiJS/builtin/credits/controllers/CreditController";
import { IDEMPOTENCY_KEY_HEADERS } from "@TenshiJS/openapi/RouteRegistry";
import { CREDIT_LEDGER_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { CREDIT_ACTION_EXAMPLE, CREDIT_ACTION_PRICES_ON_SALE, CREDIT_ADJUSTMENT, CREDIT_AUTO_PAY, CREDIT_AUTO_PAY_RETRY, CREDIT_CAPS, CREDIT_BALANCE, CREDIT_HISTORY, CREDIT_PACK_QUOTE, CREDIT_PACKS, CREDIT_PURCHASE, CREDIT_WALLET, CREDITS_BY_CLIENT } from "@TenshiJS/builtin/credits/CreditSchemas";
import { RETURN_HOST } from "@TenshiJS/builtin/billing/BillingSchemas";
import { declareCreditAction } from "@TenshiJS/credits/CreditActions";

/** Who sees the wallet of any owner, and who adjusts it (the admin gets them). */
export const CREDITS_READ_PERMISSION = "credits.read";
export const CREDITS_ADJUST_PERMISSION = "credits.adjust";

/**
 * 2.1p.2: the action of the sample route POST /examples/credits/product-description: replace it with the ones of your application.
 * Declared here, at the top level, so it exists before the start seeds credit_action_prices; an application declares its own actions
 * the same way in the routes file of its module. It is work of the AI on purpose: what the code makes by itself (a PDF, an Excel) costs 0.
 */
export const PRODUCT_DESCRIPTION_ACTION = declareCreditAction({
    code: "product_description", credits: 5, name: "Write a product description",
    description: "The AI writes the text of a product for your store",
    translations: {
        es: { name: "Escribir la descripción de un producto", description: "La IA escribe el texto de un producto para tu tienda" },
        "pt-BR": { name: "Escrever a descrição de um produto", description: "A IA escreve o texto de um produto para sua loja" },
        "zh-CN": { name: "撰写商品描述", description: "AI 为你的商店撰写商品文案" },
        ja: { name: "商品説明を書く", description: "AIがお店の商品の文章を書きます" },
    },
});

const BALANCE_EXAMPLE = { owner: { type: "user", id: "42" }, balance: 1000, reserved: 0, available: 1000, total: 1000, low: false, expiring_soon: [], paid_by_agency: null };
const PACK_EXAMPLE = { id: 1, name: "Small", credits: 1000, price: 700, currency: "USD", is_active: true, sort_order: 0, created_date: "2026-01-01T00:00:00.000Z", updated_date: "2026-01-01T00:00:00.000Z" };

/**
 * The AI credits. In multi-tenant mode the routes /me/* are of the active organization.
 *
 *   GET  /me/credits                          { owner, balance, reserved, available, total, expiring_soon: [{ credits, expires_at }] }
 *   GET  /me/credits/history?page=&size=      the ledger, newest first
 *                                             (in the workspace of a client whose agency pays: only what the client used, with no number of the agency)
 *   GET  /me/credits/clients                  how much of the credits of this agency each client used this month (organization.billing)
 *   GET  /me/credits/packs                    the packs on sale (none for that client; everything it cannot choose answers 409 credits_paid_by_agency)
 *   GET  /me/credits/prices                   2.1p.2: what each active action costs [{ code, name, description, credits }]
 *   POST /examples/credits/product-description   2.1p.2: a SAMPLE of spendCredits("product_description") (5 credits by default;
 *                                             it calls no model): replace it with your own routes; 402 { reason: "insufficient_credits", action, credits, available } without enough
 *   GET  /me/credits/packs/:id/quote          what that purchase would charge now, with the coupon the owner redeemed (nothing is written)
 *   POST /me/credits/packs/:id/purchase { provider?, flow?, payment_method_token?, manual_method?, return_host? }   (Idempotency-Key)
 *                                             { payment, next_action }: the credits come when the payment succeeds
 *                                             (multi-tenant: organization.billing)
 *   GET    /me/credits/auto-pay                3.1.3: how the wallet pays by itself (null = nothing) and what may be chosen
 *   PUT    /me/credits/auto-pay { mode, pack_id, threshold?, max_per_month?, overage_limit? }   top_up or overage, with
 *                                             the principal card (the member who sends it pays the charges)
 *   DELETE /me/credits/auto-pay                off (an overage owed is still charged when its month ends)
 *   POST   /me/credits/auto-pay/retry          charges again what failed; when it succeeds the pause ends
 *                                             (the four: multi-tenant organization.billing)
 *   GET  /me/credits/caps                       3.1.5: my monthly cap and what I used; who manages the billing also the cap of
 *                                             the wallet, of each role below its level and the exceptions of people
 *   PUT  /me/credits/caps { scope, subject?, monthly_credits }   sets one cap (null removes it): wallet, role or user
 *                                             (multi-tenant organization.billing; only roles and people below its level)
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
        this.describe("get", "/me/credits", { summary: "My AI credits: balance, reserved, available and what expires soon", response: CREDIT_BALANCE, responseExample: BALANCE_EXAMPLE });
        this.describe("get", "/me/credits/history", { summary: "My AI credit ledger, the newest first", list: CREDIT_LEDGER_LIST, response: CREDIT_HISTORY,
            query: { holds: { type: "string", enum: ["true", "false"], default: "true",
                              description: "false: without the rows reserve and release (what was only kept apart while the AI worked). A filter by type still finds them" } },
            description: "An agency reads which client used the credits (used_by), and filters by one: ?used_by_organization_id=. A client whose agency pays reads only what it used itself: " +
                "the rows consume, with balance_after, reserved_after and available_after null." });
        this.router.get("/me/credits/clients", (req: Request, res: Response) => controller().byClient(this.handler(req, res, "getMyCreditsByClient")));
        this.describe("get", "/me/credits/clients", {
            summary: "How much of the credits of my agency each client used this month",
            description: "The clients an agency pays for use its credits (TENANCY.SUB_ACCOUNT_CREDITS \"shared\"). Multi-tenant: organization.billing. A company without clients gets an empty list; " +
                "the workspace of a client answers 409 with data.reason credits_paid_by_agency.",
            response: CREDITS_BY_CLIENT,
            responseExample: { month: "2026-12", shared: true, total: 1240, own: 300, clients: [{ id: "6f1c2a52-8e3d-4b7a-9c1e-2d5f8a9b0c11", name: "Café Norte", used: 940 }] },
        });
        this.router.get("/me/credits/packs", (req: Request, res: Response) => controller().packsOnSale(this.handler(req, res, "getCreditPacksOnSale")));
        this.router.get("/me/credits/prices", (req: Request, res: Response) => controller().actionPrices(this.handler(req, res, "getCreditActionPricesOnSale")));
        this.describe("get", "/me/credits/prices", {
            summary: "What each action costs in credits (only the active ones)",
            description: "The actions the application charges with spendCredits (\"Write a product description: 5 credits\"). An action the platform turned off is free and is not listed.",
            response: CREDIT_ACTION_PRICES_ON_SALE,
            responseExample: [{ code: "product_description", name: "Write a product description", description: "The AI writes the text of a product for your store", credits: 5 }],
        });
        this.router.post("/examples/credits/product-description", (req: Request, res: Response) =>
            controller().actionExample(new RequestHandlerBuilder(res, req).setMethod("creditActionExample").spendCredits(PRODUCT_DESCRIPTION_ACTION.code).build()));
        this.describe("post", "/examples/credits/product-description", {
            noBody: true,
            summary: "A sample route that charges the action product_description (402 without enough credits)",
            description: "The price is reserved before the work and charged when the answer is < 400; a failure gives it back. The sample calls no model: " +
                "in a real route the call to the AI says free: coveredByAction(res), so its tokens are not charged on top of the price. " +
                "Answers 402 with data { reason: \"insufficient_credits\", action, credits, available } when the owner has not enough: credits is what the action costs, available what the owner has.",
            response: CREDIT_ACTION_EXAMPLE,
            responseExample: { done: true, action: "product_description", credits: 5 },
        });
        this.router.get("/me/credits/packs/:id/quote", (req: Request, res: Response) => controller().quotePack(this.handler(req, res, "quoteCreditPack")));
        this.router.post("/me/credits/packs/:id/purchase", (req: Request, res: Response) => controller().purchase(this.handler(req, res, "purchaseCreditPack")));
        // 3.1.3: how the wallet pays by itself when the credits run out
        this.router.get("/me/credits/auto-pay", (req: Request, res: Response) => controller().autoPay(this.handler(req, res, "getCreditAutoPay")));
        this.router.put("/me/credits/auto-pay", (req: Request, res: Response) => controller().chooseAutoPay(this.handler(req, res, "chooseCreditAutoPay")));
        this.router.delete("/me/credits/auto-pay", (req: Request, res: Response) => controller().turnOffAutoPay(this.handler(req, res, "turnOffCreditAutoPay")));
        this.router.post("/me/credits/auto-pay/retry", (req: Request, res: Response) => controller().retryAutoPay(this.handler(req, res, "retryCreditAutoPay")));
        // 3.1.5: the monthly caps of the credits (the wallet, each role, one person)
        this.router.get("/me/credits/caps", (req: Request, res: Response) => controller().caps(this.handler(req, res, "getCreditCaps")));
        this.router.put("/me/credits/caps", (req: Request, res: Response) => controller().setCap(this.handler(req, res, "setCreditCap")));
        const capsExample = {
            enabled: true, month: "2026-12", resets_at: "2027-01-01T00:00:00.000Z",
            mine: { limit: null, source: null, used: 120 },
            wallet: { limit: 2000, used: 1240 },
            roles: [{ code: "sales", name: "Sales", level: 30, monthly_credits: 300 }, { code: "client", name: "Client", level: 10, monthly_credits: 0 }],
            people: [{ user_id: "6f1c2a52-8e3d-4b7a-9c1e-2d5f8a9b0c11", name: "Lucía Mora", email: "lucia@example.com", role_code: "sales", monthly_credits: 800, used: 410 }],
            paid_by_agency: null,
        };
        this.describe("get", "/me/credits/caps", {
            summary: "My monthly cap of AI credits; who manages the billing also sees the caps of the account, its roles and its people",
            description: "Every person sees its own cap (its exception, else the one of its role) and what it used this month. Who manages the billing (multi-tenant: organization.billing) " +
                "also gets wallet (the cap of the whole account), roles (only the roles below its level) and people (the exceptions of people whose role is below its level); for the rest they are null. " +
                "The months are calendar months, UTC. Added in 3.1.5.",
            response: CREDIT_CAPS, responseExample: capsExample,
        });
        this.describe("put", "/me/credits/caps", {
            summary: "Set or remove one monthly cap of AI credits: the whole account, each person of a role, or one person",
            description: "scope wallet: every person and action together. scope role (subject = the code of the role): each person of the role on its own; 0 = the role uses no credits (no AI). " +
                "scope user (subject = the id of a member): an exception that wins over the cap of its role. monthly_credits null removes the cap. Roles and people only of an organization, " +
                "and only below the level of who sets it (403). A call that would pass a cap is refused before anything is used: 402 with data.reason credit_cap (cap, source, limit, used, resets_at). " +
                "409 caps_unavailable when CREDITS.CAPS.ENABLED is off. Answers the caps as GET does.",
            response: CREDIT_CAPS, responseExample: capsExample,
            body: { type: "object", required: ["scope", "monthly_credits"], properties: {
                scope: { type: "string", enum: ["wallet", "role", "user"] },
                subject: { type: "string", maxLength: 100, description: "role: the code of the role; user: the id of the person; wallet: not used" },
                monthly_credits: { type: ["integer", "null"], minimum: 0, description: "The credits a month (0 = none); null removes the cap" } } },
            example: { scope: "role", subject: "sales", monthly_credits: 300 },
        });
        const autoPayExample = {
            setting: { mode: "top_up", is_active: true, pack_id: 1, threshold: 200, max_per_month: 3, overage_limit: 0, owed: 0, charges_this_month: 1,
                       charging: false, paused: false, paused_at: null, pause_reason: null, max_loss_usd: 0 },
            options: { top_up: { available: true, max_per_month: 10 }, overage: { available: false, plan_max: 0, max_loss_usd: 0 },
                       card: { provider: "stripe", brand: "visa", last4: "4242", chargeable: true } },
        };
        this.describe("get", "/me/credits/auto-pay", {
            summary: "How my AI credits are paid by themselves when they run out (top-up or overage), and what I may choose",
            description: "options says what the platform and the plan offer, the principal card that would pay, and (overage) the most the platform can lose. Multi-tenant: organization.billing. Added in 3.1.3.",
            response: CREDIT_AUTO_PAY, responseExample: autoPayExample,
        });
        this.describe("put", "/me/credits/auto-pay", {
            summary: "Choose how my AI credits are paid by themselves",
            description: "top_up: when the available credits go below threshold the pack is bought with the principal card, at most max_per_month times a month (prepaid). " +
                "overage: when the credits run out the AI goes on up to overage_limit credits (never more than the overage_max of the plan), charged at the price per credit of the pack: " +
                "a pack each time the debt reaches its credits and the rest when the month ends; a charge that fails pauses the AI (402, data.paused = payment_failed) until POST /me/credits/auto-pay/retry. " +
                "One way at a time; both need a principal card that can be charged by itself (409 no_payment_method); 409 auto_pay_unavailable when the platform or the plan does not offer it.",
            response: CREDIT_AUTO_PAY, responseExample: autoPayExample,
            body: { type: "object", required: ["mode", "pack_id"], properties: {
                mode: { type: "string", enum: ["top_up", "overage"] }, pack_id: { type: "integer", minimum: 1 },
                threshold: { type: "integer", minimum: 1, description: "top_up (required): it buys when the available credits go below this" },
                max_per_month: { type: "integer", minimum: 1, description: "top_up (required): the most purchases a month (up to CREDITS.AUTO_TOP_UP.MAX_PER_MONTH)" },
                overage_limit: { type: "integer", minimum: 1, description: "overage (required): the most credits used and not paid yet (up to the overage_max of the plan)" } } },
            example: { mode: "top_up", pack_id: 1, threshold: 200, max_per_month: 3 },
        });
        this.describe("delete", "/me/credits/auto-pay", {
            noBody: true, summary: "Stop paying my AI credits by themselves (an overage owed is still charged when its month ends)",
            response: CREDIT_AUTO_PAY, responseExample: { ...autoPayExample, setting: { ...autoPayExample.setting, is_active: false } },
        });
        this.describe("post", "/me/credits/auto-pay/retry", {
            noBody: true, summary: "Charge again the automatic payment that failed (the pause ends when it succeeds)",
            description: "The whole debt of the overage, or the pack of the top-up, with the principal card now. 404 when nothing waits for a retry; 402 payment_failed when it fails again.",
            response: CREDIT_AUTO_PAY_RETRY,
        });

        this.router.get(admin, (req: Request, res: Response) => controller().wallet(this.handler(req, res, "getCreditWallet", CREDITS_READ_PERMISSION)));
        this.router.post(`${admin}/adjust`, (req: Request, res: Response) => controller().adjust(this.handler(req, res, "adjustCredits", CREDITS_ADJUST_PERMISSION)));

        // What the controller reads from the body, and the header that stops a second purchase or adjustment
        this.describe("get", "/me/credits/packs", { summary: "The packs of credits on sale", response: CREDIT_PACKS, responseExample: [PACK_EXAMPLE] });
        this.describe("get", admin, { summary: "The wallet of an owner and a page of its ledger (admin, credits.read)", list: CREDIT_LEDGER_LIST, response: CREDIT_WALLET });
        this.describe("get", "/me/credits/packs/:id/quote", {
            summary: "What a pack of credits would cost now, with the coupon already redeemed (nothing is bought)",
            description: "The total POST /me/credits/packs/:id/purchase charges: the price of the pack minus what a coupon the owner ALREADY REDEEMED takes off (one limited to plans or prices, or one that would leave " +
                "nothing to pay, takes nothing off a pack). Before redeeming a coupon, GET /me/coupons/quote?code=&pack_id= says what it would do. The credit of the owner (owner_credit) is for its plan: a pack never uses it. " +
                "Same permission (multi-tenant: organization.billing) and same errors as the purchase. It writes nothing. Added in 2.1v.",
            response: CREDIT_PACK_QUOTE,
            responseExample: { pack_id: 1, credits: 1000, currency: "USD", price: 700, price_display: "7.00", discount: 70, discount_display: "0.70", coupon_code: "WELCOME10", total: 630, total_display: "6.30" },
        });
        this.describe("post", "/me/credits/packs/:id/purchase", {
            summary: "Buy a pack of AI credits",
            description: "A coupon the owner redeemed that is not limited to plans or prices takes something off the price of the pack: GET /me/credits/packs/:id/quote says the total before paying. " +
                "The credits are added when the payment succeeds (payment.status succeeded); next_action says what the client does for a payment that is not finished.",
            response: CREDIT_PURCHASE,
            headers: IDEMPOTENCY_KEY_HEADERS,
            body: { type: "object", properties: { provider: { type: "string" }, flow: { type: "string" }, payment_method_token: { type: "string" }, manual_method: { type: "string" },
                                                  return_host: RETURN_HOST } },
            example: { provider: "{{payment_provider}}", flow: "direct", payment_method_token: "{{payment_method_token}}" },
        });
        this.describe("post", `${admin}/adjust`, {
            summary: "Add or remove credits by hand (a new row of the ledger, audited)",
            response: CREDIT_ADJUSTMENT,
            headers: IDEMPOTENCY_KEY_HEADERS,
            body: { type: "object", required: ["amount", "reason"], properties: { amount: { type: "integer" }, reason: { type: "string" } } },
            example: { amount: 100, reason: "goodwill" },
        });
    }
}

export default CreditRoutes;
