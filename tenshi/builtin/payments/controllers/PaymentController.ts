import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController, { ActionContext } from "@TenshiJS/generics/Controller/ActionController";
import { ConstFunctions, ConstHTTPRequest, ConstMessagesJson } from "@TenshiJS/consts/Const";
import { Payment } from "@TenshiJS/entity/Payment";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { dateQuery, idParam, listQueryOf, pageOf, paginationOf, textQuery } from "@TenshiJS/helpers/RequestParams";
import { PAYMENT_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { isPaymentStatus } from "@TenshiJS/payments/PaymentStateMachine";
import { PaymentEventRepository } from "@TenshiJS/payments/PaymentRecordsRepository";
import { paymentServices } from "@TenshiJS/payments";
import { paymentEventToResponse, paymentToResponse, proofToResponse, refundToResponse } from "@TenshiJS/builtin/payments/dtos/PaymentDTO";
import { PAYMENT_RULES } from "@TenshiJS/builtin/payments/utils/PaymentErrorRules";
import { recordAudit } from "@TenshiJS/audit/AuditRecorder";
import { planNameOf } from "@TenshiJS/billing/Plans";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { mayManageBilling } from "@TenshiJS/builtin/billing/controllers/BillingController";
import type { PaymentViewer } from "@TenshiJS/payments/PaymentService";

/*
    The routes of the payments (see PaymentRoutes.ts):

      /me/payments...        the payments of the logged-in user (its own data, no module): list, read
                             (with next_action), confirm after a redirect, cancel, upload a receipt
      /payments...           the admin (module PAYMENT): list, read with refunds / receipts / events,
                             refund, approve or reject a manual payment, read a receipt
      /payments/webhooks/:p  the providers (no JWT, no API key: the signature proves who sends it)
*/
export default class PaymentController extends ActionController {

    constructor(private readonly events: PaymentEventRepository = new PaymentEventRepository()) {
        super(Payment);
    }

    private get services() {
        return paymentServices();
    }

    /**
     * Multi-tenant mode: the active company of the request, and whether the person may manage its billing (then the
     * payments of the company are its to read, like its receipts). Nothing in single mode.
     */
    private async spaceOf(jwt: ActionContext["jwt"]): Promise<Pick<PaymentViewer, "organizationId" | "billing">> {
        if (!isMultiTenant()) return {};
        const organizationId = typeof jwt.org === "string" && jwt.org !== "" ? jwt.org : null;
        return { organizationId, billing: organizationId !== null && (await mayManageBilling(jwt)) };
    }

    /** run() with the :id of the path. [admin] = the viewer sees every payment (the routes of the module PAYMENT). */
    private withPayment(reqHandler: RequestHandler, action: string | null, admin: boolean,
                        work: (id: number, context: ActionContext) => Promise<unknown>) {
        return this.run(reqHandler, action, async (context) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return context.httpExec.paramsError();
            if (!admin) Object.assign(context.viewer, await this.spaceOf(context.jwt));
            // The /me routes only reach the user's own payments, also for an administrator; the
            // routes of the module PAYMENT (role already checked) reach every payment
            context.viewer.isAdmin = admin;
            return work(id, context);
        });
    }

    //*************************************** */
    //   The owner
    //*************************************** */

    /**
     * GET /me/payments?page=&size=: single mode, the person's. Multi-tenant mode, the ones of the active company only (never one
     * made for another company): all of them for whoever may manage its billing, the person's own for anybody else.
     */
    async myPayments(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            const { page, size } = pageOf(reqHandler.getRequest());
            const space = await this.spaceOf(jwt);
            const whose = space.organizationId === undefined ? { userId: viewer.userId }
                : { organizationId: space.organizationId, userId: space.billing ? null : viewer.userId };
            const { rows, total } = await this.services.payments.payments.list({ ...whose, list: listQueryOf(reqHandler.getRequest(), PAYMENT_LIST) }, page, size);
            return httpExec.successAction(rows.map(row => paymentToResponse(row)), ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        });
    }

    /** GET /me/payments/:id (with its next_action while it is not finished) */
    async myPayment(reqHandler: RequestHandler): Promise<any> {
        return this.withPayment(reqHandler, null, false, async (id, { viewer, httpExec }) => {
            const payment = await this.services.payments.get(viewer, id);
            const proofs = await this.services.manual.proofsOf(viewer, id);
            return httpExec.successAction({ ...paymentToResponse(payment, true), proofs: proofs.map(proofToResponse) }, ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /**
     * POST /me/payments/:id/confirm { return? }: reads it again from the provider (after coming back from a hosted checkout). A page that
     * saves a card (Tilopay) sends back its query: the front end passes it as { return: { token, code, crd, brand, "last-digits" } }
     * and the server charges the saved card; the charge, not the query, decides whether it was paid.
     */
    async confirm(reqHandler: RequestHandler): Promise<any> {
        return this.withPayment(reqHandler, null, false, async (id, { viewer, httpExec }) => {
            const sent = reqHandler.getRequest().body?.return;
            const params: Record<string, string> = {};
            if (sent && typeof sent === "object") {
                for (const key of ["token", "code", "crd", "brand", "last-digits"]) {
                    if (typeof sent[key] === "string" && sent[key].length <= 300) params[key] = sent[key];
                }
            }
            return httpExec.successAction(paymentToResponse(await this.services.payments.confirm(viewer, id, eventContextOf(reqHandler.getResponse()), params), true),
                "PAYMENT_CONFIRMED");
        });
    }

    /** POST /me/payments/:id/cancel */
    async cancel(reqHandler: RequestHandler): Promise<any> {
        return this.withPayment(reqHandler, null, false, async (id, { viewer, httpExec }) =>
            httpExec.successAction(paymentToResponse(await this.services.payments.cancel(viewer, id, eventContextOf(reqHandler.getResponse()))),
                "PAYMENT_CANCELED"));
    }

    /** POST /me/payments/:id/proof (multipart, field "file"): the receipt of a manual payment. */
    async uploadProof(reqHandler: RequestHandler): Promise<any> {
        return this.withPayment(reqHandler, null, false, async (id, { viewer, httpExec }) => {
            const proof = await this.services.manual.uploadProof(viewer, id, (reqHandler.getRequest() as any).file,
                eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(proofToResponse(proof), "PAYMENT_PROOF_UPLOADED");
        });
    }

    /** GET /me/payments/:id/proofs/:proofId/file and GET /payments/:id/proofs/:proofId/file */
    async proofFile(reqHandler: RequestHandler, admin: boolean): Promise<any> {
        return this.withPayment(reqHandler, admin ? ConstFunctions.GET_BY_ID : null, admin, async (id, { viewer, httpExec }) => {
            const proofId = idParam(reqHandler.getRequest(), "proofId");
            if (proofId === null) return httpExec.paramsError();
            const { proof, file } = await this.services.manual.proofFile(viewer, id, proofId);
            const res = reqHandler.getResponse();
            res.setHeader("Content-Type", proof.content_type);
            res.setHeader("Content-Disposition", `attachment; filename="${proof.file_name}"`);
            file.stream.pipe(res);
            return undefined;
        });
    }

    //*************************************** */
    //   The admin (module PAYMENT)
    //*************************************** */

    /** GET /payments?user_id=&payer=&status=&provider=&flow=&from=&to=&page=&size= (payer: a part of the name or email of who paid, or of the company) */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ httpExec }) => {
            const query = reqHandler.getRequest().query;
            const status = textQuery(query.status, 30);
            const from = dateQuery(query.from);
            const to = dateQuery(query.to);
            if ((status !== null && !isPaymentStatus(status)) || from === "invalid" || to === "invalid") {
                return httpExec.validationError(ConstMessagesJson.INVALID_QUERY_PARAMS);
            }
            const { page, size } = pageOf(reqHandler.getRequest());
            const { rows, total } = await this.services.payments.payments.list({
                userId: textQuery(query.user_id, 100), payer: textQuery(query.payer, 100), status, provider: textQuery(query.provider, 30), flow: textQuery(query.flow, 20), from, to,
                list: listQueryOf(reqHandler.getRequest(), PAYMENT_LIST),
            }, page, size);
            const payers = await this.services.payments.payments.payersOf(rows);
            const language = this.textLanguage(reqHandler);
            const names = new Map(await Promise.all([...new Set(rows.map(row => row.plan_code).filter((code): code is string => !!code))]
                .map(async code => [code, await planNameOf(code, language)] as const)));
            return httpExec.successAction(rows.map(row => ({ ...paymentToResponse(row), plan_name: row.plan_code ? (names.get(row.plan_code) ?? null) : null,
                                                             ...payers.get(Number(row.id)) })), ConstHTTPRequest.GET_ALL_SUCCESS,
                paginationOf(total, page, size));
        });
    }

    /** GET /payments/:id with who paid it (2.1w), its refunds, receipts and the webhooks received for it */
    async getOne(reqHandler: RequestHandler): Promise<any> {
        return this.withPayment(reqHandler, ConstFunctions.GET_BY_ID, true, async (id, { viewer, httpExec }) => {
            const payment = await this.services.payments.get(viewer, id);
            return httpExec.successAction({
                ...paymentToResponse(payment),
                plan_name: await planNameOf(payment.plan_code, this.textLanguage(reqHandler)),
                ...(await this.services.payments.payments.payersOf([payment])).get(Number(payment.id)),
                refunds: (await this.services.payments.refundsOf(id)).map(refundToResponse),
                proofs: (await this.services.manual.proofsOf(viewer, id)).map(proofToResponse),
                events: (await this.events.forPayment(id)).map(paymentEventToResponse),
            }, ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /**
     * POST /payments/:id/refund { amount?, reason? } (amount in minor units; default everything left).
     * Header Idempotency-Key required: the same key answers the first refund again (never two refunds).
     */
    async refund(reqHandler: RequestHandler): Promise<any> {
        return this.withPayment(reqHandler, ConstFunctions.UPDATE, true, async (id, { viewer, httpExec }) => {
            const req = reqHandler.getRequest();
            const body = req.body ?? {};
            const amount = body.amount === undefined || body.amount === null ? null : body.amount;
            const reason = typeof body.reason === "string" ? body.reason : null;
            const { payment, refund } = await this.services.payments.refund(viewer.userId, id, amount, reason, eventContextOf(reqHandler.getResponse()),
                req.header("idempotency-key") ?? null);
            // "unknown" = the provider did not answer: it is being verified (never send it again with another key)
            return httpExec.successAction({ payment: paymentToResponse(payment), refund: refundToResponse(refund) },
                refund.status === "unknown" ? "REFUND_BEING_VERIFIED" : "PAYMENT_REFUNDED");
        });
    }

    /**
     * POST /payments/:id/refunds/:refundId/resolve { status: "succeeded" | "failed", note? } (B1, always
     * audited): an admin closes an open refund that the provider cannot be asked about, after checking
     * the provider's dashboard.
     */
    async resolveRefund(reqHandler: RequestHandler): Promise<any> {
        return this.withPayment(reqHandler, ConstFunctions.UPDATE, true, async (id, { httpExec }) => {
            const refundId = idParam(reqHandler.getRequest(), "refundId");
            if (refundId === null) return httpExec.paramsError();
            const body = reqHandler.getRequest().body ?? {};
            const note = typeof body.note === "string" ? body.note.slice(0, 250) : null;
            const context = eventContextOf(reqHandler.getResponse());
            const { payment, refund } = await this.services.payments.resolveRefund(id, refundId, body.status, note, context);
            await recordAudit({ action: "payment.refund_resolved", entity: "Payment", entityId: id,
                                changes: { refund_id: refundId, status: refund.status, note }, context });
            return httpExec.successAction({ payment: paymentToResponse(payment), refund: refundToResponse(refund) }, "REFUND_RESOLVED");
        });
    }

    /** POST /payments/:id/approve { note? }: a manual payment whose money arrived (always audited) */
    async approve(reqHandler: RequestHandler): Promise<any> {
        return this.withPayment(reqHandler, ConstFunctions.UPDATE, true, async (id, { viewer, httpExec }) => {
            const note = typeof reqHandler.getRequest().body?.note === "string" ? reqHandler.getRequest().body.note : null;
            const context = eventContextOf(reqHandler.getResponse());
            const payment = await this.services.manual.approve(viewer.userId, id, note, context);
            await recordAudit({ action: "payment.manual_approved", entity: "Payment", entityId: id, changes: { note }, context });
            return httpExec.successAction(paymentToResponse(payment), "PAYMENT_APPROVED");
        });
    }

    /** POST /payments/:id/reject { reason }: a manual payment whose money did not arrive (always audited) */
    async reject(reqHandler: RequestHandler): Promise<any> {
        return this.withPayment(reqHandler, ConstFunctions.UPDATE, true, async (id, { viewer, httpExec }) => {
            const reason = typeof reqHandler.getRequest().body?.reason === "string" ? reqHandler.getRequest().body.reason : null;
            const context = eventContextOf(reqHandler.getResponse());
            const payment = await this.services.manual.reject(viewer.userId, id, reason, context);
            await recordAudit({ action: "payment.manual_rejected", entity: "Payment", entityId: id, changes: { reason }, context });
            return httpExec.successAction(paymentToResponse(payment), "PAYMENT_REJECTED");
        });
    }

    //*************************************** */
    //   The providers
    //*************************************** */

    /**
     * POST /payments/webhooks/:provider: verified by the adapter of the provider, stored once, and
     * processed by the queue. It answers at once (providers retry slow answers).
     */
    async webhook(reqHandler: RequestHandler): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        try {
            const req = reqHandler.getRequest();
            const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
            const result = await this.services.webhooks.receive(String(req.params.provider ?? ""), { rawBody, headers: req.headers });
            return httpExec.successAction(result, result.received === 0 && result.duplicates > 0 ? "PAYMENT_WEBHOOK_DUPLICATE" : "PAYMENT_WEBHOOK_RECEIVED");
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, PAYMENT_RULES);
    }
}
