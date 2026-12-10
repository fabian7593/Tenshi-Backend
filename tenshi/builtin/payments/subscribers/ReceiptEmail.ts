import ConfigManager from "@TenshiJS/config/ConfigManager";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { Receipt } from "@TenshiJS/entity/Receipt";
import { BillingDetails } from "@TenshiJS/entity/BillingDetails";
import { formatDate, formatMoney } from "@TenshiJS/i18n/Formats";
import { pickLanguage } from "@TenshiJS/i18n/PersonLanguage";
import { ReceiptService } from "@TenshiJS/payments/Receipts";
import { receiptPdf } from "@TenshiJS/payments/ReceiptPdf";
import { receiptFileName } from "@TenshiJS/builtin/payments/dtos/ReceiptDTO";
import { sendTemplatedEmail } from "@TenshiJS/services/EmailServices/SendTemplatedEmail";
import { insertLogBackend } from "@TenshiJS/utils/logsUtils";

/*
    The e-mail of a receipt (paymentReceiptEmail, the PDF attached): when a receipt is issued and PAYMENTS.RECEIPTS.EMAIL is true,
    it goes to the person who paid and, when it is another address, to the billing email of the owner (its billing details).
    It runs in the background after the payment committed: a failure (the email service is down, the PDF could not be made) is
    logged and never fails the payment nor the receipt, which can always be downloaded from GET /me/receipts/pdf.
*/

/** The name of the subscriber (a test removes it by this name). */
export const RECEIPT_EMAIL_SUBSCRIBER = "payments:receipt-email";

/** Sends the receipt [receiptId] by email now (what the subscriber does); returns how many emails it sent. */
export async function sendReceiptEmail(receiptId: number): Promise<number> {
    const receipt = await (await Database.getInstance()).manager.findOne(Receipt, { where: { id: receiptId } });
    if (!receipt) return 0;
    const view = await new ReceiptService().renderOf(receipt);
    const pdf = await receiptPdf(view);
    const manager = (await Database.getInstance()).manager;
    const payer = (await manager.query("SELECT email, first_name, last_name FROM users WHERE id = ? LIMIT 1", [receipt.user_id]))[0] ?? null;
    const details = await manager.findOne(BillingDetails, { where: { owner_id: receipt.owner_id } });

    // The language the receipt was issued in is the one of the payer; the PDF may come in the default one (no font for its language)
    const language = pickLanguage(receipt.language);
    const recipients = new Map<string, { email: string; name: string }>();
    if (payer?.email) recipients.set(String(payer.email).toLowerCase(), { email: payer.email, name: [payer.first_name, payer.last_name].filter(Boolean).join(" ") });
    if (details?.email && !recipients.has(details.email.toLowerCase())) {
        recipients.set(details.email.toLowerCase(), { email: details.email, name: details.legal_name ?? details.email });
    }
    const timeZone = ConfigManager.getInstance().getConfig().PLANS.TIMEZONE;
    let sent = 0;
    for (const recipient of recipients.values()) {
        const ok = await sendTemplatedEmail("paymentReceiptEmail", recipient.email, language, {
            userName: recipient.name || recipient.email, number: receipt.number, total: formatMoney(Number(receipt.total), receipt.currency, language),
            date: formatDate(receipt.issued_at, language, timeZone), description: view.lines.map(line => line.description).join(", "),
        }, [{ filename: receiptFileName(receipt.number), content: pdf }]);
        if (ok) sent++;
    }
    return sent;
}

export function registerReceiptEmail(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("receipt.issued", async (event) => {
        if (!ConfigManager.getInstance().getConfig().PAYMENTS.RECEIPTS.EMAIL) return;
        try {
            await sendReceiptEmail(event.receiptId);
        } catch (error) {
            // Never fails the payment: the receipt is saved and can be downloaded
            await insertLogBackend("receiptEmail", "ReceiptEmail", `The email of the receipt ${event.number} could not be sent: ${error instanceof Error ? error.message : String(error)}`,
                500, "ERROR", null, null).catch(() => undefined);
        }
    }, { mode: "async", name: RECEIPT_EMAIL_SUBSCRIBER });
}
