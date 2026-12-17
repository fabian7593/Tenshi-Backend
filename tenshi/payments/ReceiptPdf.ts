import fs from "fs";
import PDFDocument from "pdfkit";
import ConfigManager from "tenshi/config/ConfigManager";
import { Language } from "tenshi/i18n/Languages";
import { formatDate, formatMoney } from "tenshi/i18n/Formats";
import { textsFor } from "tenshi/i18n/Texts";
import { pickLanguage } from "tenshi/i18n/ActiveLanguages";
import { pdfLanguageOf, receiptFont, sayMissingFont } from "tenshi/payments/ReceiptFonts";
import { ReceiptParty, ReceiptView, receiptLineText } from "tenshi/payments/Receipts";

/*
    The PDF of a receipt, made with pdfkit (MIT, no browser, no network). It is drawn from the snapshot of the receipt, so it is
    the same document every time it is asked for; the only thing that can change is the note of a refund made afterwards.

    Texts in the language the receipt was issued in (tenshi/data/json/i18n/receipts.<language>.json), with its dates and amounts.
    The font is Helvetica (one of the 14 standard PDF fonts, no file to ship): it prints the letters and signs of western languages
    (ñ, ç, accents, ¿, ¡, €...); a character outside that set is printed as "?" instead of a broken glyph. A language with a font in
    PAYMENTS.RECEIPTS.FONTS uses it; zh-CN and ja need one, and without it the PDF is drawn in the default language (see
    tenshi/payments/ReceiptFonts.ts). What people wrote (names, addresses) is printed as it is.

    The logo is optional: PAYMENTS.RECEIPTS.SELLER.LOGO_PATH is a path of a PNG or JPEG file of the server (never a URL, so
    the server never downloads anything to make a PDF); a path that cannot be read is ignored.
*/

const say = textsFor("receipts");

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

/** The logo configured, as bytes (null when there is none or it cannot be read as a PNG or JPEG). */
export function receiptLogo(): Buffer | null {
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

function partyLines(party: ReceiptParty, language: Language): string[] {
    return [party.name, party.tax_id ? say(language, "pdf.field", { label: say(language, "pdf.taxId"), value: party.tax_id }) : null, ...party.address, party.email]
        .filter((line): line is string => Boolean(line));
}

/**
 * The texts of [receipt] in [language]: the lines are written again when the PDF is not in the language of the receipt, and then the plan
 * has its original name (the translated one may need the font that is missing). The price of a seat whose sign the font cannot print
 * ([font] false: Helvetica) is written with the code of its currency, like the amounts.
 */
function linesIn(receipt: ReceiptView, language: Language, font: boolean): Array<{ description: string; quantity: number; amount: number }> {
    return receipt.lines.map(line => {
        const other = language !== receipt.language;
        const what = line.what && other ? { ...line.what, name: line.what.originalName ?? line.what.name } : line.what;
        let description = what && other ? receiptLineText(language, what) : line.description;
        if (what?.seats && !font) {
            const sign = formatMoney(what.seats.unitAmount, what.seats.currency, language);
            if (printable(sign) !== sign) description = receiptLineText(language, what, "code");
        }
        return { description, quantity: line.quantity, amount: line.amount };
    });
}

/** The PDF of [receipt] as bytes. */
export function receiptPdf(receipt: ReceiptView): Promise<Buffer> {
    const wanted = pickLanguage(receipt.language);
    const language = pdfLanguageOf(wanted);
    sayMissingFont(wanted, language);
    const font = receiptFont(language);
    const t = (key: string, variables: Record<string, string | number> = {}) => say(language, `pdf.${key}`, variables);
    const timeZone = ConfigManager.getInstance().getConfig().PLANS.TIMEZONE;
    const money = (amount: number) => {
        const withSign = formatMoney(amount, receipt.currency, language);
        // A sign Helvetica does not have (₩, ₹, ₱...) is never printed as "?": the code of the currency goes instead
        return font || printable(withSign) === withSign ? withSign : formatMoney(amount, receipt.currency, language, "code");
    };
    const field = (label: string, value: string) => t("field", { label, value });

    return new Promise<Buffer>((resolve, reject) => {
        const doc = new PDFDocument({ size: "A4", margin: 50, info: { Title: `${t("title")} ${receipt.number}`, Author: receipt.seller.name ?? "" } });
        const chunks: Buffer[] = [];
        doc.on("data", (chunk: Buffer) => chunks.push(chunk));
        doc.on("end", () => resolve(Buffer.concat(chunks)));
        doc.on("error", reject);

        // One weight per custom font: a regular file is drawn for both the texts and the labels
        if (font) doc.registerFont("Receipt", font);
        const regular = font ? "Receipt" : "Helvetica";
        const bold = font ? "Receipt" : "Helvetica-Bold";
        const draw = (value: string) => font ? value.replace(/[\r\t]/g, " ") : printable(value);

        const left = doc.page.margins.left;
        const right = doc.page.width - doc.page.margins.right;
        const text = (value: string, x: number, y: number, options: PDFKit.Mixins.TextOptions = {}) => doc.text(draw(value), x, y, options);

        // Header: logo (optional) and the title
        const logo = receiptLogo();
        if (logo) {
            try { doc.image(logo, left, 45, { fit: [120, 50] }); } catch { /* an image pdfkit cannot read is left out */ }
        }
        doc.font(bold).fontSize(22);
        text(t("title"), left, 50, { width: right - left, align: "right" });
        doc.font(regular).fontSize(10);
        text(field(t("number"), receipt.number), left, 80, { width: right - left, align: "right" });
        text(field(t("date"), formatDate(receipt.issued_at, language, timeZone)), left, 95, { width: right - left, align: "right" });

        // Seller and buyer
        let y = 130;
        const column = (label: string, party: ReceiptParty, x: number) => {
            doc.font(bold).fontSize(9).fillColor("#666666");
            text(label.toUpperCase(), x, y, { width: 240 });
            doc.font(regular).fontSize(10).fillColor("#000000");
            let lineY = y + 14;
            for (const line of partyLines(party, language)) {
                text(line, x, lineY, { width: 240 });
                lineY += 13;
            }
            return lineY;
        };
        y = Math.max(column(t("seller"), receipt.seller, left), column(t("buyer"), receipt.buyer, left + 270)) + 20;

        // The lines
        doc.moveTo(left, y).lineTo(right, y).strokeColor("#cccccc").stroke();
        y += 8;
        doc.font(bold).fontSize(9).fillColor("#666666");
        text(t("description").toUpperCase(), left, y, { width: 300 });
        text(t("quantity").toUpperCase(), left + 320, y, { width: 40, align: "right" });
        text(t("amount").toUpperCase(), left + 380, y, { width: right - left - 380, align: "right" });
        y += 18;
        doc.font(regular).fontSize(10).fillColor("#000000");
        for (const line of linesIn(receipt, language, Boolean(font))) {
            text(line.description, left, y, { width: 310 });
            text(String(line.quantity), left + 320, y, { width: 40, align: "right" });
            text(money(line.amount), left + 380, y, { width: right - left - 380, align: "right" });
            y += Math.max(16, doc.heightOfString(draw(line.description), { width: 310 }) + 4);
        }

        // The totals
        doc.moveTo(left, y).lineTo(right, y).strokeColor("#cccccc").stroke();
        y += 8;
        const total = (label: string, value: string, strong: boolean = false) => {
            doc.font(strong ? bold : regular).fontSize(strong ? 12 : 10);
            text(label, left + 200, y, { width: 160, align: "right" });
            text(value, left + 380, y, { width: right - left - 380, align: "right" });
            y += strong ? 20 : 16;
        };
        if (receipt.discount > 0) total(t("discount"), `-${money(receipt.discount)}`);
        if (receipt.credit_applied > 0) total(t("credit"), `-${money(receipt.credit_applied)}`);
        total(t("total"), money(receipt.total), true);

        // The payment
        y += 10;
        doc.font(bold).fontSize(9).fillColor("#666666");
        text(t("payment").toUpperCase(), left, y, { width: 300 });
        y += 14;
        doc.font(regular).fontSize(10).fillColor("#000000");
        const card = receipt.payment.method?.last4;
        const method = card ? (receipt.payment.method?.brand ? t("card", { brand: receipt.payment.method.brand, last4: card }) : t("cardNoBrand", { last4: card })) : null;
        const info = [field(t("reference"), receipt.payment.reference), field(t("provider"), receipt.payment.provider), method ? field(t("method"), method) : null]
            .filter((line): line is string => line !== null);
        for (const line of info) {
            text(line, left, y, { width: right - left });
            y += 13;
        }

        // The notes of the refunds made after the receipt was issued (the receipt itself never changes)
        if (receipt.refunds.length > 0) {
            y += 10;
            doc.font(bold).fontSize(10).fillColor("#a00000");
            for (const refund of receipt.refunds) {
                text(t("refund", { amount: money(refund.amount), date: formatDate(refund.date, language, timeZone) }), left, y, { width: right - left });
                y += 14;
            }
            text(t("refundTotal", { amount: money(receipt.refunded_total) }), left, y, { width: right - left });
            y += 14;
            doc.fillColor("#000000");
        }

        doc.font(regular).fontSize(9).fillColor("#666666");
        text(t("thanks"), left, Math.max(y + 30, 700), { width: right - left, align: "center" });
        doc.end();
    });
}
