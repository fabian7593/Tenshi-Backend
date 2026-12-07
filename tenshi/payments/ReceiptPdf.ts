import fs from "fs";
import PDFDocument from "pdfkit";
import ConfigManager from "tenshi/config/ConfigManager";
import { formatAmount } from "tenshi/payments/Money";
import { ReceiptLanguage, ReceiptParty, ReceiptView } from "tenshi/payments/Receipts";

/*
    The PDF of a receipt, made with pdfkit (MIT, no browser, no network). It is drawn from the snapshot of the receipt, so it is
    the same document every time it is asked for; the only thing that can change is the note of a refund made afterwards.

    Texts in English and Spanish (the language the receipt was issued in). The font is Helvetica (one of the 14 standard PDF fonts,
    no file to ship): it prints the letters and signs of western languages (ñ, accents, ¿, ¡, €...); a character outside that
    set is printed as "?" instead of a broken glyph.

    The logo is optional: PAYMENTS.RECEIPTS.SELLER.LOGO_PATH is a path of a PNG or JPEG file of the server (never a URL, so
    the server never downloads anything to make a PDF); a path that cannot be read is ignored.
*/

const TEXTS: Record<ReceiptLanguage, Record<string, string>> = {
    en: {
        title: "Receipt", number: "Receipt number", date: "Date", seller: "Seller", buyer: "Billed to", taxId: "Tax ID", description: "Description",
        quantity: "Qty", amount: "Amount", discount: "Discount", credit: "Credit applied", total: "Total paid", paymentInfo: "Payment",
        reference: "Payment reference", method: "Paid with", provider: "Provider", refund: "Refunded", on: "on", refunded: "Total refunded",
        thanks: "Thank you for your payment.", card: "card ending",
    },
    es: {
        title: "Recibo", number: "Número de recibo", date: "Fecha", seller: "Vendedor", buyer: "Facturado a", taxId: "ID fiscal", description: "Descripción",
        quantity: "Cant.", amount: "Monto", discount: "Descuento", credit: "Crédito aplicado", total: "Total pagado", paymentInfo: "Pago",
        reference: "Referencia del pago", method: "Pagado con", provider: "Proveedor", refund: "Reembolso de", on: "el", refunded: "Total reembolsado",
        thanks: "Gracias por tu pago.", card: "tarjeta terminada en",
    },
};

/** The characters Helvetica (WinAnsi) can print; the rest become "?". */
const EXTRA_PRINTABLE = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");
export function printable(text: string): string {
    let out = "";
    for (const char of text.replace(/[\r\t]/g, " ")) {
        const code = char.codePointAt(0) as number;
        out += (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || char === "\n" || EXTRA_PRINTABLE.has(char) ? char : "?";
    }
    return out;
}

function dateText(iso: string, language: ReceiptLanguage, timeZone: string): string {
    return new Intl.DateTimeFormat(language, { dateStyle: "long", timeZone }).format(new Date(iso));
}

/** The logo configured, as bytes (null when there is none or it cannot be read as a PNG or JPEG). */
function logoBytes(): Buffer | null {
    const logoPath = ConfigManager.getInstance().getConfig().PAYMENTS.RECEIPTS.SELLER.LOGO_PATH;
    if (!logoPath) return null;
    try {
        const bytes = fs.readFileSync(logoPath);
        const png = bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
        return png || jpeg ? bytes : null;
    } catch {
        return null;
    }
}

function partyLines(party: ReceiptParty, taxLabel: string): string[] {
    return [party.name, party.tax_id ? `${taxLabel}: ${party.tax_id}` : null, ...party.address, party.email].filter((line): line is string => Boolean(line));
}

/** The PDF of [receipt] as bytes. */
export function receiptPdf(receipt: ReceiptView): Promise<Buffer> {
    const language: ReceiptLanguage = receipt.language === "es" ? "es" : "en";
    const t = TEXTS[language];
    const timeZone = ConfigManager.getInstance().getConfig().PLANS.TIMEZONE;
    const money = (amount: number) => formatAmount(amount, receipt.currency);

    return new Promise<Buffer>((resolve, reject) => {
        const doc = new PDFDocument({ size: "A4", margin: 50, info: { Title: `${t.title} ${receipt.number}`, Author: receipt.seller.name ?? "" } });
        const chunks: Buffer[] = [];
        doc.on("data", (chunk: Buffer) => chunks.push(chunk));
        doc.on("end", () => resolve(Buffer.concat(chunks)));
        doc.on("error", reject);

        const left = doc.page.margins.left;
        const right = doc.page.width - doc.page.margins.right;
        const text = (value: string, x: number, y: number, options: PDFKit.Mixins.TextOptions = {}) => doc.text(printable(value), x, y, options);

        // Header: logo (optional) and the title
        const logo = logoBytes();
        if (logo) {
            try { doc.image(logo, left, 45, { fit: [120, 50] }); } catch { /* an image pdfkit cannot read is left out */ }
        }
        doc.font("Helvetica-Bold").fontSize(22);
        text(t.title, left, 50, { width: right - left, align: "right" });
        doc.font("Helvetica").fontSize(10);
        text(`${t.number}: ${receipt.number}`, left, 80, { width: right - left, align: "right" });
        text(`${t.date}: ${dateText(receipt.issued_at, language, timeZone)}`, left, 95, { width: right - left, align: "right" });

        // Seller and buyer
        let y = 130;
        const column = (label: string, party: ReceiptParty, x: number) => {
            doc.font("Helvetica-Bold").fontSize(9).fillColor("#666666");
            text(label.toUpperCase(), x, y, { width: 240 });
            doc.font("Helvetica").fontSize(10).fillColor("#000000");
            let lineY = y + 14;
            for (const line of partyLines(party, t.taxId)) {
                text(line, x, lineY, { width: 240 });
                lineY += 13;
            }
            return lineY;
        };
        y = Math.max(column(t.seller, receipt.seller, left), column(t.buyer, receipt.buyer, left + 270)) + 20;

        // The lines
        doc.moveTo(left, y).lineTo(right, y).strokeColor("#cccccc").stroke();
        y += 8;
        doc.font("Helvetica-Bold").fontSize(9).fillColor("#666666");
        text(t.description.toUpperCase(), left, y, { width: 300 });
        text(t.quantity.toUpperCase(), left + 320, y, { width: 40, align: "right" });
        text(t.amount.toUpperCase(), left + 380, y, { width: right - left - 380, align: "right" });
        y += 18;
        doc.font("Helvetica").fontSize(10).fillColor("#000000");
        for (const line of receipt.lines) {
            text(line.description, left, y, { width: 310 });
            text(String(line.quantity), left + 320, y, { width: 40, align: "right" });
            text(money(line.amount), left + 380, y, { width: right - left - 380, align: "right" });
            y += Math.max(16, doc.heightOfString(printable(line.description), { width: 310 }) + 4);
        }

        // The totals
        doc.moveTo(left, y).lineTo(right, y).strokeColor("#cccccc").stroke();
        y += 8;
        const total = (label: string, value: string, bold: boolean = false) => {
            doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(bold ? 12 : 10);
            text(label, left + 200, y, { width: 160, align: "right" });
            text(value, left + 380, y, { width: right - left - 380, align: "right" });
            y += bold ? 20 : 16;
        };
        if (receipt.discount > 0) total(t.discount, `-${money(receipt.discount)}`);
        if (receipt.credit_applied > 0) total(t.credit, `-${money(receipt.credit_applied)}`);
        total(t.total, money(receipt.total), true);

        // The payment
        y += 10;
        doc.font("Helvetica-Bold").fontSize(9).fillColor("#666666");
        text(t.paymentInfo.toUpperCase(), left, y, { width: 300 });
        y += 14;
        doc.font("Helvetica").fontSize(10).fillColor("#000000");
        const method = receipt.payment.method?.last4
            ? `${receipt.payment.method.brand ? `${receipt.payment.method.brand} ` : ""}${t.card} ${receipt.payment.method.last4}` : null;
        const info = [`${t.reference}: ${receipt.payment.reference}`, `${t.provider}: ${receipt.payment.provider}`, method ? `${t.method}: ${method}` : null]
            .filter((line): line is string => line !== null);
        for (const line of info) {
            text(line, left, y, { width: right - left });
            y += 13;
        }

        // The notes of the refunds made after the receipt was issued (the receipt itself never changes)
        if (receipt.refunds.length > 0) {
            y += 10;
            doc.font("Helvetica-Bold").fontSize(10).fillColor("#a00000");
            for (const refund of receipt.refunds) {
                text(`${t.refund} ${money(refund.amount)} ${t.on} ${dateText(refund.date, language, timeZone)}`, left, y, { width: right - left });
                y += 14;
            }
            text(`${t.refunded}: ${money(receipt.refunded_total)}`, left, y, { width: right - left });
            y += 14;
            doc.fillColor("#000000");
        }

        doc.font("Helvetica").fontSize(9).fillColor("#666666");
        text(t.thanks, left, Math.max(y + 30, 700), { width: right - left, align: "center" });
        doc.end();
    });
}
