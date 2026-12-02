import multer from "multer";
import { NextFunction } from "express";
import { config } from "@TenshiJS/index";
import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import PaymentController from "@TenshiJS/builtin/payments/controllers/PaymentController";
import { IDEMPOTENCY_KEY_HEADERS } from "@TenshiJS/openapi/RouteRegistry";
import { PAYMENT_LIST } from "@TenshiJS/generics/CoreListSpecs";

/** Permission module of the admin routes of the payments. */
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
 *   The administrator (module PAYMENT):
 *     GET  /payments?user_id=&status=&provider=&flow=&from=&to=     (GET_ALL)
 *     GET  /payments/:id                       with refunds, receipts and webhooks          (GET_BY_ID)
 *     GET  /payments/:id/proofs/:proofId/file                                               (GET_BY_ID)
 *     POST /payments/:id/refund { amount?, reason? }    total or partial, Idempotency-Key  (UPDATE)
 *     POST /payments/:id/refunds/:refundId/resolve { status, note? }: close an open refund by hand (UPDATE)
 *     POST /payments/:id/approve { note? } / reject { reason }    manual payments           (UPDATE)
 *   The providers (no JWT, no API key; the raw body is kept for the signature; PAYMENTS.WEBHOOK_RATE_LIMIT):
 *     POST /payments/webhooks/:provider        fake, stripe, paypal, tilopay
 */
class PaymentRoutes extends GenericRoutes {
    constructor() {
        super(new PaymentController(), "/payments");
    }

    private handler(req: Request, res: Response, method: string, admin: boolean = false): RequestHandler {
        const builder = new RequestHandlerBuilder(res, req).setMethod(method);
        if (admin) builder.isValidateRole(PAYMENT_MODULE);
        return builder.build();
    }

    protected initializeRoutes() {
        const controller = () => this.getController() as PaymentController;
        const base = this.getRouterName();

        // The webhooks first: "/payments/webhooks/x" must never be read as a payment id
        this.router.post(`${base}/webhooks/:provider`, routeRateLimit("payment-webhooks", () => config.PAYMENTS.WEBHOOK_RATE_LIMIT),
            (req: Request, res: Response) => controller().webhook(this.handler(req, res, "paymentWebhook")));

        this.router.get("/me/payments", (req: Request, res: Response) => controller().myPayments(this.handler(req, res, "listMyPayments")));
        this.router.get("/me/payments/:id", (req: Request, res: Response) => controller().myPayment(this.handler(req, res, "getMyPayment")));
        this.router.post("/me/payments/:id/confirm", (req: Request, res: Response) => controller().confirm(this.handler(req, res, "confirmPayment")));
        this.router.post("/me/payments/:id/cancel", (req: Request, res: Response) => controller().cancel(this.handler(req, res, "cancelPayment")));
        this.router.post("/me/payments/:id/proof", proofUpload, (req: Request, res: Response) =>
            controller().uploadProof(this.handler(req, res, "uploadPaymentProof")));
        this.router.get("/me/payments/:id/proofs/:proofId/file", (req: Request, res: Response) =>
            controller().proofFile(this.handler(req, res, "getMyPaymentProof"), false));

        this.router.get(base, (req: Request, res: Response) => controller().list(this.handler(req, res, "listPayments", true)));
        this.describe("get", base, { summary: "Every payment (the admin)", list: PAYMENT_LIST });
        this.describe("get", "/me/payments", { summary: "My payments", list: PAYMENT_LIST });
        this.router.get(`${base}/:id`, (req: Request, res: Response) => controller().getOne(this.handler(req, res, "getPayment", true)));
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
            headers: IDEMPOTENCY_KEY_HEADERS,
            body: { type: "object", properties: { amount: { type: "number" }, reason: { type: "string" } } },
            example: { reason: "requested by the customer" },
        });
        this.describe("post", "/me/payments/:id/proof", {
            summary: "Upload the receipt of a manual payment (one file)",
            contentType: "multipart/form-data",
            body: { type: "object", required: ["file"], properties: { file: { type: "string", format: "binary" } } },
        });
    }
}

export default PaymentRoutes;
