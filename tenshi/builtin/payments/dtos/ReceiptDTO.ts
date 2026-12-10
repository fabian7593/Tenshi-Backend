import { Receipt } from "@TenshiJS/entity/Receipt";
import { toDecimalString } from "@TenshiJS/payments/Money";
import { ReceiptView } from "@TenshiJS/payments/Receipts";

/** A receipt in a list: what identifies it and what it charged. */
export function receiptSummaryToResponse(receipt: Receipt, refundedTotal: number = 0): Record<string, unknown> {
    const total = Number(receipt.total);
    return {
        id: receipt.id, number: receipt.number, payment_id: receipt.payment_id, currency: receipt.currency,
        total, total_display: toDecimalString(total, receipt.currency), language: receipt.language,
        issued_at: new Date(receipt.issued_at).toISOString(), refunded_total: refundedTotal,
    };
}

/** A receipt in full: its snapshot (seller, buyer, lines, discount, payment) and the refunds made after it was issued. */
export function receiptToResponse(view: ReceiptView): Record<string, unknown> {
    const display = (amount: number) => toDecimalString(amount, view.currency);
    return {
        id: view.id, number: view.number, payment_id: view.payment.id, currency: view.currency,
        total: view.total, total_display: display(view.total), language: view.language, issued_at: view.issued_at,
        seller: view.seller, buyer: view.buyer,
        lines: view.lines.map(line => ({ description: line.description, quantity: line.quantity, amount: line.amount, amount_display: display(line.amount) })),
        discount: view.discount, credit_applied: view.credit_applied,
        payment: view.payment,
        refunds: view.refunds.map(refund => ({ ...refund, amount_display: display(refund.amount) })),
        refunded_total: view.refunded_total,
    };
}

/** The file name of the PDF of a receipt: its number with the characters a file name allows ("R-2026-000123.pdf"). */
export function receiptFileName(number: string): string {
    return `${number.replace(/[^A-Za-z0-9._-]/g, "_")}.pdf`;
}
