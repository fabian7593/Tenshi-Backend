import multer from "multer";
import express, { NextFunction } from "express";
import { config } from "@TenshiJS/index";
import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import PaymentController from "@TenshiJS/builtin/payments/controllers/PaymentController";
import { IDEMPOTENCY_KEY_HEADERS } from "@TenshiJS/openapi/RouteRegistry";
import { PAYMENT_LIST } from "@TenshiJS/generics/CoreListSpecs";
import ReceiptController from "@TenshiJS/builtin/payments/controllers/ReceiptController";
import FakeCheckoutController from "@TenshiJS/builtin/payments/controllers/FakeCheckoutController";
import PaymentMethodController from "@TenshiJS/builtin/payments/controllers/PaymentMethodController";
import { noProbe } from "@TenshiJS/openapi/RouteProbe";
import {
    ADMIN_PAYMENTS, PAYMENT, PAYMENTS, PAYMENT_ADMIN_DETAIL, PAYMENT_DETAIL, PAYMENT_METHOD, PAYMENT_METHOD_LIST, PAYMENT_METHOD_STARTED, PAYMENT_PROOF, RECEIPT,
    RECEIPTS_LIST, REFUND_RESULT,
} from "@TenshiJS/builtin/payments/PaymentSchemas";

/** Permission module of the admin routes of the payments. */

const DATE = "2026-01-15T12:00:00.000Z";

const PAYMENT_EXAMPLE = {
    id: 41, reference: "PAY-7F3K9Q2M", user_id: "5b9f2f0e-3c1a-4a52-9d0e-1f7a6a2f8c11", organization_id: "0b7c1f7e-6a57-4d0e-8a53-3f4e0f0b9a11", amount: 700, amount_display: "7.00", currency: "USD", status: "succeeded",
    flow: "direct", provider: "stripe", purpose: "subscription", plan_code: "pro", quantity: null, subscription_id: 12, amount_refunded: 0, failure_reason: null,
    created_date: DATE, succeeded_at: DATE,
};

/** What the platform sees of it: who paid (2.1w) */
const ADMIN_PAYMENT_EXAMPLE = {
    ...PAYMENT_EXAMPLE, organization: { id: "0b7c1f7e-6a57-4d0e-8a53-3f4e0f0b9a11", name: "Example Bakery Inc." },
    payer: { id: PAYMENT_EXAMPLE.user_id, name: "Sam Lee", email: "sam@example.com" }, plan_name: "Pro",
};

const RECEIPT_SUMMARY_EXAMPLE = {
    id: 8, number: "R-2026-000123", payment_id: 41, currency: "USD", total: 700, total_display: "7.00", language: "en", issued_at: DATE, refunded_total: 0,
};

const RECEIPT_EXAMPLE = {
    ...RECEIPT_SUMMARY_EXAMPLE,
    seller: { name: "Example Bakery Inc.", tax_id: "3-101-123456", address: ["Calle 1", "San Jose, CR"], email: "billing@bakery.example" },
    buyer: { name: "Sam Lee", tax_id: null, address: [], email: "sam@example.com" },
    lines: [{ description: "Pro (monthly)", quantity: 1, amount: 700, amount_display: "7.00" }],
    discount: 0, credit_applied: 0,
    payment: { id: 41, reference: "PAY-7F3K9Q2M", provider: "stripe", provider_payment_id: "pi_3Nxxxx", method: { brand: "visa", last4: "4242" } },
    refunds: [],
};

/** 2.1x: a saved payment method (GET /me/payment_methods) */
const PAYMENT_METHOD_EXAMPLE = {
    id: 3, provider: "stripe", type: "card", brand: "visa", last4: "4242", exp_month: 12, exp_year: 2029, wallet: null, role: "principal",
    expired: false, expires_soon: false, created_date: DATE,
};

const PAYMENT_METHOD_LIST_EXAMPLE = {
    methods: [PAYMENT_METHOD_EXAMPLE, { ...PAYMENT_METHOD_EXAMPLE, id: 4, type: "wallet", brand: "mastercard", last4: "4444", exp_month: 1, exp_year: 2027, wallet: "apple_pay", role: "backup" }],
    providers: ["stripe"], renews_automatically: true, renewal_provider: "stripe",
};

export const PAYMENT_MODULE = "PAYMENT";

/** The receipt of a manual payment: one file "file" in memory, at most PAYMENTS.PROOF_MAX_MB (read on every request). */
const proofUpload = (req: Request, res: Response, next: NextFunction) =>
    multer({ storage: multer.memoryStorage(), limits: { fileSize: config.PAYMENTS.PROOF_MAX_MB * 1024 * 1024, files: 1 } })
        .single("file")(req, res, (error?: any) => {
            // A file too big (or a second file) is answered by the service as an invalid receipt
            if (error) (req as any).file = undefined;
            next();
        });

/**
 * Payments (module payments). Every route answers 404 with a message while MODULES.payments is false
 * (read on every request, see tenshi/modules).
 *
 *   The logged-in user (its own payments; a payment starts with POST /me/subscription):
 *     GET  /me/payments                        list
 *     GET  /me/payments/:id                    one, with next_action while it is not finished
 *     POST /me/payments/:id/confirm            read it again from the provider (after a hosted checkout)
 *     POST /me/payments/:id/cancel             a payment not finished
 *     POST /me/payments/:id/proof              multipart "file": the receipt of a manual payment
 *     GET  /me/payments/:id/proofs/:proofId/file
 *     GET  /me/receipts?page=&size=            my receipts, newest first (one per succeeded payment with an amount; multi-tenant: organization.billing)
 *     GET  /me/receipts/get?id=                one receipt as it was issued (seller, buyer, lines, totals, refund notes)
 *     GET  /me/receipts/pdf?id=                the receipt as a PDF file (application/pdf, attachment <number>.pdf), in its language
 *     GET    /me/payment_methods               2.1x: the saved payment methods of the payer (principal, backup), multi-tenant: organization.billing
 *     POST   /me/payment_methods { provider }  Idempotency-Key: starts adding one at the provider (nothing is charged)
 *     POST   /me/payment_methods/:id/confirm   reads it at the provider once the person finished there
 *     PATCH  /me/payment_methods/:id { role }  principal, backup or null
 *     DELETE /me/payment_methods/:id           removes it (the provider forgets the card)
 *   The administrator (module PAYMENT):
 *     GET  /payments?user_id=&payer=&status=&provider=&flow=&from=&to=     (GET_ALL)
 *     GET  /payments/:id                       with refunds, receipts and webhooks          (GET_BY_ID)
 *     GET  /payments/:id/proofs/:proofId/file                                               (GET_BY_ID)
 *     GET  /payments/:id/receipt, /payments/:id/receipt/pdf   the receipt of a payment          (GET_BY_ID)
 *     POST /payments/:id/refund { amount?, reason? }    total or partial, Idempotency-Key  (UPDATE)
 *     POST /payments/:id/refunds/:refundId/resolve { status, note? }: close an open refund by hand (UPDATE)
 *     POST /payments/:id/approve { note? } / reject { reason }    manual payments           (UPDATE)
 *   The providers (no JWT, no API key; the raw body is kept for the signature; PAYMENTS.WEBHOOK_RATE_LIMIT):
 *     POST /payments/webhooks/:provider        fake, stripe, paypal, tilopay
 *   The checkout of the fake provider (browser pages, HTML, public; 404 while the provider is off; see FakeCheckoutController):
 *     GET  /payments/fake/checkout, /payments/fake/checkout/embedded, /payments/fake/checkout/3ds
 *     POST /payments/fake/checkout/:payment/:result
 */
class PaymentRoutes extends GenericRoutes {
    private readonly receiptController = new ReceiptController();
    private readonly fakeCheckout = new FakeCheckoutController();
    private readonly methodController = new PaymentMethodController();

    constructor() {
        super(new PaymentController(), "/payments");
    }

    private handler(req: Request, res: Response, method: string, admin: boolean = false): RequestHandler {
        const builder = new RequestHandlerBuilder(res, req).setMethod(method);
        if (admin) builder.isValidateRole(PAYMENT_MODULE);
        return builder.build();
    }

    /** 2.1x: the documentation of the routes of the saved payment methods. */
    private describePaymentMethods(): void {
        const billing = "Multi-tenant: the methods belong to the company and need organization.billing (403 without it).";
        this.describe("get", "/me/payment_methods", {
            summary: "My saved payment methods (principal and backup), the providers that can save one now, and whether the plan renews by itself",
            description: `The principal is what the renewals charge; the backup is tried once when the principal is declined. Cards are not edited: a new expiry is a new card (add it, make it the principal, remove the old one). expired and expires_soon (30 days) are computed. ${billing}`,
            response: PAYMENT_METHOD_LIST, responseExample: PAYMENT_METHOD_LIST_EXAMPLE,
        });
        this.describe("post", "/me/payment_methods", {
            summary: "Start adding a payment method at a provider (nothing is saved nor charged until it is confirmed)",
            description: "next_action: Stripe answers embedded with the client_secret of a SetupIntent (usage off_session) and the publishable_key, for the Payment Element or the Express Checkout Element " +
                "(Apple Pay, Google Pay); Tilopay answers redirect to its page that saves the card; the fake provider answers redirect straight back with token=fake_tok_success. A page of the provider " +
                "comes back to PAYMENTS.METHODS_RETURN_URL (default <origin of RETURN_URL>/billing/payment-methods) with ?added=<id>, at the custom domain of the company when return_host is valid. " +
                `Then POST /me/payment_methods/{id}/confirm. The same Idempotency-Key answers the same method again; with another provider 422. ${billing}`,
            body: { type: "object", required: ["provider"], properties: {
                provider: { type: "string", description: "One of providers of GET /me/payment_methods" },
                return_host: { type: "string", description: "The custom domain of the company the person is on (2.1r.2): one that does not count is ignored" },
            } },
            example: { provider: "stripe" }, headers: IDEMPOTENCY_KEY_HEADERS,
            response: PAYMENT_METHOD_STARTED,
            responseExample: { id: 5, next_action: { type: "embedded", provider: "stripe", client_secret: "seti_1Nxxxx_secret_xxxx", publishable_key: "pk_test_xxxx" } },
        });
        this.describe("post", "/me/payment_methods/:id/confirm", {
            summary: "Read the new payment method at its provider once the person finished there",
            description: "Send the query of the return of a provider's page as return (Tilopay: token, code, brand, last-digits; the fake one: token, and optionally brand, last-digits, exp_month, exp_year, wallet). " +
                "Stripe needs nothing: the SetupIntent is read. The first method becomes the principal. It can be called again (a saved method answers itself). " +
                "409 with reason pending while the person has not finished at the provider; 409 setup_failed when the provider did not save it (add it again).",
            body: { type: "object", properties: { return: { type: "object", description: "The query of the redirect back from the page of the provider", additionalProperties: { type: "string" } } } },
            example: { return: { token: "{{card_token}}", code: "1", brand: "VISA", "last-digits": "4242" } }, headers: { "Idempotency-Key": { ...IDEMPOTENCY_KEY_HEADERS["Idempotency-Key"], required: false,
                description: "Optional: confirming twice changes nothing (the method is saved once)" } },
            response: PAYMENT_METHOD, responseExample: PAYMENT_METHOD_EXAMPLE,
        });
        this.describe("patch", "/me/payment_methods/:id", {
            summary: "Make a method the principal or the backup (or neither); answers the list",
            description: "principal: the old principal becomes a plain saved method, and the plan charges the new one from its next renewal (Stripe: default_payment_method of its subscription). " +
                "backup: never the principal (409 is_principal); the old backup becomes plain. null: the principal only when the plan does not renew by itself with it (409 principal_in_use).",
            body: { type: "object", required: ["role"], properties: { role: { type: ["string", "null"], enum: ["principal", "backup", null] } } },
            example: { role: "backup" }, response: PAYMENT_METHOD_LIST, responseExample: PAYMENT_METHOD_LIST_EXAMPLE,
        });
        this.describe("delete", "/me/payment_methods/:id", {
            summary: "Remove a payment method; answers the list",
            description: "A plain method or the backup is always removed. The principal is refused while the plan renews by itself with its provider: 409 principal_in_use (choose another principal first) " +
                "or last_method_in_use (it is the only method: add another one or cancel the renewal). The provider forgets the card.",
            noBody: true, response: PAYMENT_METHOD_LIST, responseExample: { ...PAYMENT_METHOD_LIST_EXAMPLE, methods: [PAYMENT_METHOD_EXAMPLE] },
        });
    }

    protected initializeRoutes() {
        const controller = () => this.getController() as PaymentController;
        const base = this.getRouterName();

        // The webhooks first: "/payments/webhooks/x" must never be read as a payment id
        this.router.post(`${base}/webhooks/:provider`, routeRateLimit("payment-webhooks", () => config.PAYMENTS.WEBHOOK_RATE_LIMIT),
            (req: Request, res: Response) => controller().webhook(this.handler(req, res, "paymentWebhook")));

        // The pages of the checkout of the fake provider (HTML for a browser, not part of the JSON API). They go before "/payments/:id"
        // and are marked noProbe(): they answer HTML and never build a RequestHandler
        const fakePath = `${base}/fake/checkout`;
        const fakeLimit = routeRateLimit("fake-checkout", () => config.PAYMENTS.WEBHOOK_RATE_LIMIT);
        const fakePage = (view: "checkout" | "embedded" | "3ds") => noProbe((req: Request, res: Response, next: NextFunction) =>
            this.fakeCheckout.page(req, res, view).catch(next));
        this.router.get(fakePath, fakeLimit, fakePage("checkout"));
        this.router.get(`${fakePath}/embedded`, fakeLimit, fakePage("embedded"));
        this.router.get(`${fakePath}/3ds`, fakeLimit, fakePage("3ds"));
        this.router.post(`${fakePath}/:payment/:result`, fakeLimit, express.urlencoded({ extended: false, limit: "10kb" }),
            noProbe((req: Request, res: Response, next: NextFunction) => this.fakeCheckout.press(req, res).catch(next)));
        const fakeNote = "A page for a browser (HTML), not part of the JSON API. Public: the id of a pending payment of the fake provider is the key, and the buttons carry a token of the page. " +
            "404 while PAYMENTS.PROVIDERS.FAKE.ENABLED is false (the production guard refuses the fake provider).";
        this.describe("get", fakePath, {
            summary: "Checkout page of the fake provider (redirect flow, test mode)", description: `${fakeNote} Shows the amount and the reference; its buttons send a signed webhook as a real provider would.`,
            query: { payment: { type: "string", description: "The provider_payment_id of the payment (fake_pay_...)" }, reference: { type: "string", description: "The reference of the payment (shown only)" } },
            queryRequired: ["payment"], response: { type: "string" },
        });
        this.describe("get", `${fakePath}/embedded`, {
            summary: "Checkout page of the fake provider for an iframe (embedded flow, test mode)",
            description: `${fakeNote} The only page that may be framed, and only by SERVER.CORS.ALLOWED_ORIGINS (frame-ancestors). After a button it tells the parent with postMessage { type: "tenshi:fake-payment", payment, status } to COMPANY.FRONT_END_HOST. A payment started with a valid return_host: that domain may frame it and gets the message.`,
            query: { payment: { type: "string", description: "The provider_payment_id of the payment (fake_pay_...)" } }, queryRequired: ["payment"], response: { type: "string" },
        });
        this.describe("get", `${fakePath}/3ds`, {
            summary: "The bank screen of the fake provider (3-D Secure, test mode)", description: `${fakeNote} Approve or Fail.`,
            query: { payment: { type: "string", description: "The provider_payment_id of the payment (fake_pay_...)" } }, queryRequired: ["payment"], response: { type: "string" },
        });
        this.describe("post", `${fakePath}/:payment/:result`, {
            summary: "A button of the fake checkout: sends the signed webhook and goes back to the application",
            description: `${fakeNote} result: pay_save (pays and saves the card), pay_once (pays, no saved method), decline, cancel (sends nothing) on the checkout pages; approve, fail on the 3-D Secure screen. ` +
                "The event goes through POST /payments/webhooks/fake's own path (signature, stored once, queue). 303 to PAYMENTS.RETURN_URL (CANCEL_URL for cancel), at the custom domain of the company when the payment started with a valid return_host (checked again here); the embedded page answers HTML. " +
                "403 without the token of the page, 409 when the payment is no longer waiting.",
            contentType: "application/x-www-form-urlencoded",
            body: { type: "object", required: ["token"], properties: { token: { type: "string", description: "The token of the page (hidden field)" },
                                                                      view: { type: "string", enum: ["checkout", "embedded", "3ds"], description: "The page the button is on" } } },
            example: { token: "{{checkout_token}}", view: "checkout" }, response: { type: "string" },
        });

        this.router.get("/me/payments", (req: Request, res: Response) => controller().myPayments(this.handler(req, res, "listMyPayments")));
        this.router.get("/me/payments/:id", (req: Request, res: Response) => controller().myPayment(this.handler(req, res, "getMyPayment")));
        this.router.post("/me/payments/:id/confirm", (req: Request, res: Response) => controller().confirm(this.handler(req, res, "confirmPayment")));
        this.router.post("/me/payments/:id/cancel", (req: Request, res: Response) => controller().cancel(this.handler(req, res, "cancelPayment")));
        this.router.post("/me/payments/:id/proof", proofUpload, (req: Request, res: Response) =>
            controller().uploadProof(this.handler(req, res, "uploadPaymentProof")));
        this.router.get("/me/payments/:id/proofs/:proofId/file", (req: Request, res: Response) =>
            controller().proofFile(this.handler(req, res, "getMyPaymentProof"), false));

        // The receipts of the owner (organization.billing in multi-tenant mode); the routes with ?id= never clash with a payment id
        const receipts = () => this.receiptController;
        this.router.get("/me/receipts", (req: Request, res: Response) => receipts().myReceipts(this.handler(req, res, "listMyReceipts")));
        this.router.get("/me/receipts/get", (req: Request, res: Response) => receipts().myReceipt(this.handler(req, res, "getMyReceipt")));
        this.router.get("/me/receipts/pdf", (req: Request, res: Response) => receipts().myReceiptPdf(this.handler(req, res, "getMyReceiptPdf")));

        // 2.1x: the saved payment methods of the payer (organization.billing in multi-tenant mode)
        const methods = () => this.methodController;
        this.router.get("/me/payment_methods", (req: Request, res: Response) => methods().list(this.handler(req, res, "listMyPaymentMethods")));
        this.router.post("/me/payment_methods", (req: Request, res: Response) => methods().add(this.handler(req, res, "addPaymentMethod")));
        this.router.post("/me/payment_methods/:id/confirm", (req: Request, res: Response) => methods().confirm(this.handler(req, res, "confirmPaymentMethod")));
        this.router.patch("/me/payment_methods/:id", (req: Request, res: Response) => methods().update(this.handler(req, res, "updatePaymentMethod")));
        this.router.delete("/me/payment_methods/:id", (req: Request, res: Response) => methods().remove(this.handler(req, res, "removePaymentMethod")));
        this.describePaymentMethods();

        this.router.get(base, (req: Request, res: Response) => controller().list(this.handler(req, res, "listPayments", true)));
        this.describe("get", base, { summary: "Every payment (the admin)", paged: true,
            description: "?payer= finds the payments by a part of the name or the email of who paid, or of the name of the company; ?user_id= those of one account.", list: PAYMENT_LIST, response: ADMIN_PAYMENTS, responseExample: [ADMIN_PAYMENT_EXAMPLE] });
        this.describe("get", "/me/payments", { summary: "My payments", paged: true, list: PAYMENT_LIST, response: PAYMENTS, responseExample: [PAYMENT_EXAMPLE] });
        this.describe("get", "/me/payments/:id", {
            summary: "One of my payments, with its next_action while it is not finished and the proofs of a manual payment",
            response: PAYMENT_DETAIL, responseExample: { ...PAYMENT_EXAMPLE, next_action: { type: "none" }, proofs: [] },
        });
        this.describe("post", "/me/payments/:id/confirm", {
            summary: "Read the payment again from its provider (after coming back from a hosted checkout)",
            description: "A page that saves a card (Tilopay, for a recurring plan or a free trial that asks for the card first) sends the customer back with token, code, crd, brand and last-digits in the query. " +
                "Send them as return: the server charges the saved card (when the payment has an amount) and the payment is paid only if that charge is approved. The same call twice charges once: " +
                "the second one finds the payment already claimed. A charge without a clear answer leaves the payment unknown (status \"unknown\") until the reconciliation reads it.",
            body: { type: "object", properties: { return: { type: "object", description: "The query of the redirect back from the page that saved the card", additionalProperties: { type: "string" } } } },
            example: { return: { token: "{{card_token}}", code: "1", brand: "VISA", "last-digits": "4242" } },
            response: PAYMENT, responseExample: PAYMENT_EXAMPLE,
        });
        this.describe("post", "/me/payments/:id/cancel", { noBody: true, summary: "Cancel a payment that was not finished",
            description: "The provider is asked before the payment is closed, so the status of the answer is the one to show: canceled; succeeded when it had been charged a moment before (what was bought " +
                "is delivered); or unknown when the provider did not say (it is verified by itself in some minutes). 409 when it is already being verified.", response: PAYMENT, responseExample: { ...PAYMENT_EXAMPLE, status: "canceled" } });
        this.describe("get", "/me/receipts", {
            summary: "My receipts (the organization's in multi-tenant mode), newest first",
            description: "One receipt per succeeded payment that charged something, numbered <PREFIX><YEAR>-<6 digits> (PAYMENTS.RECEIPTS.PREFIX) with no gaps. Multi-tenant: needs organization.billing.",
            paged: true, response: RECEIPTS_LIST, responseExample: [RECEIPT_SUMMARY_EXAMPLE],
        });
        this.describe("get", "/me/receipts/get", {
            summary: "One receipt in full: the seller, the buyer (the billing details when it was issued), the lines, the discount and the refunds made after",
            description: "A receipt is a snapshot: changing the plan, the prices or the billing details never changes a receipt that exists. 404 with the message RECEIPT_NOT_FOUND for the receipt of another owner.",
            query: { id: { type: "integer", description: "The id of the receipt (GET /me/receipts)" } },
            response: RECEIPT, responseExample: RECEIPT_EXAMPLE,
        });
        this.describe("get", "/me/receipts/pdf", {
            summary: "The PDF of a receipt (application/pdf, attachment R-2026-000123.pdf)",
            description: "In the language the receipt was issued in (the language of the person who paid). Chinese and Japanese need a font in PAYMENTS.RECEIPTS.FONTS: " +
                         "without it the PDF comes in the default language. A refund made later shows as a note on it.",
            query: { id: { type: "integer", description: "The id of the receipt (GET /me/receipts)" } },
            responseContentType: "application/pdf",
        });
        this.router.get(`${base}/:id`, (req: Request, res: Response) => controller().getOne(this.handler(req, res, "getPayment", true)));
        this.describe("get", `${base}/:id`, { summary: "A payment with its refunds, proofs and webhook events (the admin)", response: PAYMENT_ADMIN_DETAIL,
                                              responseExample: { ...ADMIN_PAYMENT_EXAMPLE, refunds: [], proofs: [], events: [] } });
        this.router.get(`${base}/:id/receipt`, (req: Request, res: Response) => receipts().paymentReceipt(this.handler(req, res, "getPaymentReceipt", true)));
        this.router.get(`${base}/:id/receipt/pdf`, (req: Request, res: Response) => receipts().paymentReceiptPdf(this.handler(req, res, "getPaymentReceiptPdf", true)));
        this.describe("get", `${base}/:id/receipt`, { summary: "The receipt of a payment (the admin)", response: RECEIPT, responseExample: RECEIPT_EXAMPLE });
        this.describe("get", `${base}/:id/receipt/pdf`, { summary: "The PDF of the receipt of a payment (the admin)", responseContentType: "application/pdf" });
        this.router.get(`${base}/:id/proofs/:proofId/file`, (req: Request, res: Response) =>
            controller().proofFile(this.handler(req, res, "getPaymentProof", true), true));
        this.router.post(`${base}/:id/refund`, (req: Request, res: Response) => controller().refund(this.handler(req, res, "refundPayment", true)));
        this.router.post(`${base}/:id/refunds/:refundId/resolve`, (req: Request, res: Response) =>
            controller().resolveRefund(this.handler(req, res, "resolveRefund", true)));
        this.router.post(`${base}/:id/approve`, (req: Request, res: Response) => controller().approve(this.handler(req, res, "approvePayment", true)));
        this.router.post(`${base}/:id/reject`, (req: Request, res: Response) => controller().reject(this.handler(req, res, "rejectPayment", true)));

        // What the controller reads from the body, and the header that stops a second refund
        this.describe("post", `${base}/:id/refund`, {
            summary: "Refund a payment, in full or in part",
            response: REFUND_RESULT,
            responseExample: { payment: { ...PAYMENT_EXAMPLE, status: "refunded", amount_refunded: 700 },
                               refund: { id: 3, payment_id: 41, amount: 700, currency: "USD", status: "succeeded", reason: "requested by the customer", created_by: "admin", failure_reason: null, created_date: DATE } },
            headers: IDEMPOTENCY_KEY_HEADERS,
            body: {
                type: "object",
                properties: {
                    amount: { type: ["integer", "null"], minimum: 1, description: "What to refund, in minor units (700 = 7.00); at most what is left of the payment. Without it (or null) the whole rest is refunded" },
                    reason: { type: "string", description: "Why (up to 250 characters are kept)" },
                },
            },
            example: { reason: "requested by the customer" },
        });
        this.describe("post", `${base}/:id/refunds/:refundId/resolve`, {
            summary: "Close an open refund by hand, after checking the dashboard of the provider",
            description: "Only a refund that is pending or unknown. status says what happened at the provider; note is kept in the audit (up to 250 characters). Always audited.",
            body: {
                type: "object", required: ["status"],
                properties: {
                    status: { type: "string", enum: ["succeeded", "failed"], description: "succeeded: the provider refunded it; failed: it did not" },
                    note: { type: "string", description: "A note for the audit (up to 250 characters)" },
                },
            },
            example: { status: "succeeded", note: "Checked in the dashboard of the provider" },
        });
        this.describe("post", `${base}/:id/approve`, {
            summary: "Approve a manual payment whose money arrived",
            description: "Only a manual payment that waits for its receipt to be reviewed. It succeeds and what it paid is applied. Always audited.",
            body: { type: "object", properties: { note: { type: "string", description: "A note kept with the review of the receipt" } } },
            example: { note: "Transfer received" },
        });
        this.describe("post", `${base}/:id/reject`, {
            summary: "Reject a manual payment whose money did not arrive",
            description: "Only a manual payment that waits for its receipt to be reviewed. It fails with the reason. Always audited.",
            body: { type: "object", properties: { reason: { type: "string", description: "Why it was rejected (kept with the payment and the review of the receipt)" } } },
            example: { reason: "The transfer did not arrive" },
        });
        this.describe("post", "/me/payments/:id/proof", {
            summary: "Upload the receipt of a manual payment (one file)",
            response: PAYMENT_PROOF,
            responseExample: { id: 2, payment_id: 41, file_name: "transfer.pdf", content_type: "application/pdf", size: 20480, status: "pending", reviewed_by: null,
                               review_note: null, reviewed_at: null, created_date: DATE },
            contentType: "multipart/form-data",
            body: { type: "object", required: ["file"], properties: { file: { type: "string", format: "binary" } } },
        });
    }
}

export default PaymentRoutes;
