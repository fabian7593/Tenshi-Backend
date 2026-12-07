import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstFunctions, ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { Receipt } from "@TenshiJS/entity/Receipt";
import { idParam, pageOf, paginationOf } from "@TenshiJS/helpers/RequestParams";
import { billingOwnerOf } from "@TenshiJS/billing/BillingOwner";
import { mayManageBilling } from "@TenshiJS/builtin/billing/controllers/BillingController";
import { receiptFileName, receiptSummaryToResponse, receiptToResponse } from "@TenshiJS/builtin/payments/dtos/ReceiptDTO";
import { PAYMENT_RULES } from "@TenshiJS/builtin/payments/utils/PaymentErrorRules";
import { paymentServices } from "@TenshiJS/payments";
import { receiptPdf } from "@TenshiJS/payments/ReceiptPdf";

/*
    The receipts (see PaymentRoutes.ts). A receipt belongs to the billing owner (the user in single mode, the organization in
    multi-tenant mode, where it needs organization.billing like the rest of the billing). Another owner's receipt is a 404.

      GET /me/receipts?page=&size=         the receipts of the owner, newest first
      GET /me/receipts/get?id=             one, with the seller, the buyer, the lines and the refunds made after it
      GET /me/receipts/pdf?id=             its PDF (application/pdf, attachment "R-2026-000123.pdf")
      GET /payments/:id/receipt            the admin (module PAYMENT): the receipt of any payment
      GET /payments/:id/receipt/pdf        its PDF
*/
/** The ?id= of the query: a positive whole number, or null. */
function queryId(reqHandler: RequestHandler): number | null {
    const raw = String(reqHandler.getRequest().query?.id ?? "");
    return /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : null;
}

export default class ReceiptController extends ActionController {

    constructor() {
        super(Receipt);
    }

    private get receipts() {
        return paymentServices().payments.receipts;
    }

    /** GET /me/receipts */
    async myReceipts(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await mayManageBilling(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const { page, size } = pageOf(reqHandler.getRequest());
            const { rows, total } = await this.receipts.listOf(billingOwnerOf(viewer.userId).ownerId, page, size);
            const refunded = await this.receipts.refundedTotals(rows.map(row => row.payment_id));
            return httpExec.successAction(rows.map(row => receiptSummaryToResponse(row, refunded.get(row.payment_id) ?? 0)), ConstHTTPRequest.GET_ALL_SUCCESS,
                paginationOf(total, page, size));
        });
    }

    /** GET /me/receipts/get?id= */
    async myReceipt(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await mayManageBilling(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const id = queryId(reqHandler);
            if (id === null) return httpExec.paramsError();
            const receipt = await this.receipts.findOf(billingOwnerOf(viewer.userId).ownerId, id);
            if (!receipt) return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, "RECEIPT_NOT_FOUND");
            return httpExec.successAction(receiptToResponse(await this.receipts.renderOf(receipt)), ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /** GET /me/receipts/pdf?id= */
    async myReceiptPdf(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (!(await mayManageBilling(jwt))) return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            const id = queryId(reqHandler);
            if (id === null) return httpExec.paramsError();
            const receipt = await this.receipts.findOf(billingOwnerOf(viewer.userId).ownerId, id);
            if (!receipt) return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, "RECEIPT_NOT_FOUND");
            return this.sendPdf(reqHandler, receipt);
        });
    }

    /** GET /payments/:id/receipt (admin) */
    async paymentReceipt(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ httpExec }) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            const receipt = await this.receipts.ofPayment(id);
            if (!receipt) return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, "RECEIPT_NOT_FOUND");
            return httpExec.successAction(receiptToResponse(await this.receipts.renderOf(receipt)), ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /** GET /payments/:id/receipt/pdf (admin) */
    async paymentReceiptPdf(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ httpExec }) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            const receipt = await this.receipts.ofPayment(id);
            if (!receipt) return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, "RECEIPT_NOT_FOUND");
            return this.sendPdf(reqHandler, receipt);
        });
    }

    /** Answers the PDF of [receipt] as a download. */
    private async sendPdf(reqHandler: RequestHandler, receipt: Receipt): Promise<undefined> {
        const pdf = await receiptPdf(await this.receipts.renderOf(receipt));
        const res = reqHandler.getResponse();
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename="${receiptFileName(receipt.number)}"`);
        res.setHeader("Content-Length", String(pdf.length));
        res.setHeader("Cache-Control", "private, no-store");
        res.status(200).end(pdf);
        return undefined;
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, PAYMENT_RULES);
    }
}
