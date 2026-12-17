import PDFDocument from "pdfkit";
import { formatDate } from "tenshi/i18n/Formats";
import { textsFor } from "tenshi/i18n/Texts";
import { receiptFont } from "tenshi/payments/ReceiptFonts";
import { printable } from "tenshi/payments/ReceiptPdf";
import { ReportResult } from "tenshi/reports/ReportRunner";
import { columnTitle, rangeText, valueText } from "tenshi/reports/ReportWords";
import { BORDER, HAIRLINE, INK, MUTED, Shape, ValueWriter, barsSayAll, chartHeight, chartShapes, tint } from "tenshi/reports/files/ReportChart";
import { ReportDocument, ReportItem, blocksOf, brandOf, commonRange, rowsFor } from "tenshi/reports/files/ReportDocument";

/*
    3.1.25: the reports as a PDF (pdfkit, as the receipts), with the brand of the company: its logo (or its letter), its name and
    its color on top, the numbers in cards, two small charts side by side, and each chart by date with its numbers in columns
    under it. The font of a language is the one of the receipts (PAYMENTS.RECEIPTS.FONTS).
*/

const say = textsFor("reports");
/** The rows under a chart, and the ones of a table alone: a PDF is to read, the Excel file has all of them. */
const ROWS_UNDER = 31;
const ROWS_ALONE = 300;
/** How high a chart by date is, and how little it may be to stay on the page that has room for it. */
const [CHART_HEIGHT, CHART_LEAST] = [180, 125];
const [MARGIN, GAP, PAD] = [44, 14, 14];
/** The head of a card: its title and its days. */
const CARD_HEAD = 40;
const [NUMBERS_A_ROW, BARS_IN_HALF] = [4, 7];

export function pdfFile(report: ReportDocument): Promise<Buffer> {
    const { language } = report;
    const font = receiptFont(language);
    const draw = (value: string) => (font ? value.replace(/[\r\n\t]/g, " ") : printable(value.replace(/\n/g, " ")));
    const brand = brandOf(report);
    const common = commonRange(report);
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ size: "A4", margin: MARGIN, bufferPages: true, info: { Title: report.title, Author: report.owner } });
        const chunks: Buffer[] = [];
        doc.on("data", (chunk: Buffer) => chunks.push(chunk));
        doc.on("end", () => resolve(Buffer.concat(chunks)));
        doc.on("error", reject);
        if (font) doc.registerFont("Report", font);
        const regular = font ? "Report" : "Helvetica";
        const bold = font ? "Report" : "Helvetica-Bold";
        const [left, width] = [MARGIN, doc.page.width - MARGIN * 2];
        const bottom = doc.page.height - 58;
        const half = (width - GAP) / 2;
        let y = 0;

        const text = (value: string, x: number, at: number, w: number, size: number, color: string, how: { bold?: boolean; align?: "left" | "center" | "right" } = {}) => {
            doc.font(how.bold ? bold : regular).fontSize(size).fillColor(color)
                .text(draw(value), x, at, { width: w, align: how.align ?? "left", lineBreak: false, ellipsis: true, height: size * 1.4 });
        };
        const paint = (shape: Shape) => {
            if (shape.kind === "rect") {
                if (shape.radius) doc.roundedRect(shape.x, shape.y, shape.w, shape.h, Math.min(shape.radius, shape.w / 2, shape.h / 2));
                else doc.rect(shape.x, shape.y, shape.w, shape.h);
                if (shape.border) doc.lineWidth(0.8).fillAndStroke(shape.color, shape.border);
                else doc.fill(shape.color);
            } else if (shape.kind === "dot") doc.circle(shape.x, shape.y, shape.r).fill(shape.color);
            else if (shape.kind === "text") text(shape.text, shape.x, shape.y + shape.size * 0.12, shape.w + 2, shape.size, shape.color, { bold: shape.bold, align: shape.align });
            else {
                doc.moveTo(...shape.points[0]);
                shape.points.slice(1).forEach(point => doc.lineTo(...point));
                if (shape.kind === "area") doc.closePath().fill(shape.color);
                else doc.lineWidth(shape.width).lineJoin("round").strokeColor(shape.color).stroke();
            }
        };
        const rule = (x: number, at: number, w: number, color: string = HAIRLINE) => doc.moveTo(x, at).lineTo(x + w, at).lineWidth(0.5).strokeColor(color).stroke();
        const addPage = () => {
            doc.addPage();
            // What the reader holds, on every page after the first one
            text(`${report.owner} · ${report.title}`, left, 26, width, 8, MUTED);
            rule(left, 42, width);
            y = 56;
        };
        const room = (height: number) => {
            if (y + height > bottom) addPage();
        };
        /** A currency whose sign the font does not have (₡, ₩) goes with its code. */
        const writerOf = (result: ReportResult): ValueWriter => (row, index) => {
            const value = valueText(result, row, index, language);
            return result.columns[index].type === "money" && !font && printable(value) !== value ? valueText(result, row, index, language, "code") : value;
        };
        const underTitle = (result: ReportResult) => [common === null ? rangeText(result.range, language) : "", result.reach === "own" ? say(language, "words.only_mine") : ""]
            .filter(part => part !== "").join(" · ");

        /** The cells of [result] and how wide each column wants to be. */
        const cellsOf = (result: ReportResult, limit: number, size: number) => {
            const write = writerOf(result);
            const shown = result.columns.map((_column, index) => index).filter(index => result.columns[index].role !== "currency");
            const { rows: fitting, left: more } = rowsFor(result, limit);
            const rows = fitting.map(row => shown.map(index => write(row, index)));
            const titles = shown.map(index => columnTitle(result.columns[index], language));
            doc.font(bold).fontSize(size);
            const widths = titles.map((title, at) => Math.min(220, Math.max(36, ...[title, ...rows.slice(0, 60).map(row => row[at])].map(value => doc.widthOfString(draw(value))))) + 16);
            return { rows, titles, widths, more, right: shown.map(index => ["number", "money"].includes(result.columns[index].type)) };
        };
        const cells = (values: string[], x: number, at: number, widths: number[], right: boolean[], size: number, head: boolean) => {
            values.reduce((from, value, index) => {
                text(value, from + 6, at, widths[index] - 12, size, head ? MUTED : INK, { bold: head, align: right[index] ? "right" : "left" });
                return from + widths[index];
            }, x);
        };

        /** The numbers of a chart by date, in as many columns as fit: how high they are, and how to draw them. */
        const numbersUnder = (result: ReportResult, w: number) => {
            const { rows, titles, widths, more, right } = cellsOf(result, ROWS_UNDER, 8);
            const total = widths.reduce((sum, value) => sum + value, 0);
            const columns = Math.max(1, Math.min(4, Math.floor((w + GAP) / (total + GAP)), Math.ceil(rows.length / 3)));
            const tall = Math.ceil(rows.length / columns);
            // The columns share the width; one alone keeps its size, or shrinks to it
            const each = columns === 1 ? Math.min(total, w) : (w - GAP * (columns - 1)) / columns;
            const sized = widths.map(value => (value / total) * each);
            const height = 18 + tall * 13 + (more === null ? 0 : 14);
            return { height, paint: (x: number, at: number) => {
                for (let column = 0; column < columns; column++) {
                    const from = x + column * (each + GAP);
                    const part = rows.slice(column * tall, (column + 1) * tall);
                    if (part.length === 0) continue;
                    cells(titles, from, at, sized, right, 8, true);
                    rule(from, at + 13, each, BORDER);
                    part.forEach((row, index) => cells(row, from, at + 18 + index * 13, sized, right, 8, false));
                }
                if (more !== null) text(say(language, more, { n: rows.length }), x, at + 18 + tall * 13 + 3, w, 8, MUTED);
            } };
        };

        const card = (x: number, w: number, h: number) => paint({ kind: "rect", x, y, w, h, color: "#ffffff", border: BORDER, radius: 8 });
        const headOf = ({ title, result }: ReportItem, x: number, w: number) => {
            const under = underTitle(result);
            text(title, x + PAD, y + 12, w - PAD * 2, 11, INK, { bold: true });
            if (under !== "") text(under, x + PAD, y + 26, w - PAD * 2, 8, MUTED);
            return under === "" ? CARD_HEAD - 10 : CARD_HEAD;
        };
        const drawn = (result: ReportResult, x: number, at: number, w: number, h: number) =>
            (chartShapes(result, { x, y: at, w, h }, writerOf(result), language, report.accent) ?? []).forEach(paint);
        const tallest = (items: ReportItem[]) => Math.max(...items.map(({ result }) => chartHeight(result, CHART_HEIGHT)));

        const cards = (items: ReportItem[], w: number) => {
            const height = CARD_HEAD + tallest(items) + PAD;
            room(height);
            items.forEach((item, index) => {
                const x = left + index * (w + GAP);
                card(x, w, height);
                const head = headOf(item, x, w);
                drawn(item.result, x + PAD, y + head + 4, w - PAD * 2, tallest(items));
            });
            y += height + GAP;
        };
        const chart = (item: ReportItem) => {
            const inner = width - PAD * 2;
            const empty = item.result.rows.length === 0;
            const under = empty || barsSayAll(item.result, inner, writerOf(item.result)) ? null : numbersUnder(item.result, inner);
            const rest = CARD_HEAD + (under === null ? 0 : under.height + 14) + PAD;
            const wanted = empty ? 20 : chartHeight(item.result, CHART_HEIGHT);
            const tall = wanted === CHART_HEIGHT && bottom - y - rest >= CHART_LEAST ? Math.min(wanted, bottom - y - rest) : wanted;
            const height = rest + tall;
            room(height);
            card(left, width, height);
            const head = headOf(item, left, width);
            if (empty) text(say(language, "words.empty"), left + PAD, y + head + 4, inner, 10, MUTED);
            else drawn(item.result, left + PAD, y + head + 2, inner, tall);
            under?.paint(left + PAD, y + head + tall + 14);
            y += height + GAP;
        };
        const table = (item: ReportItem) => {
            const { rows, titles, widths, more, right } = cellsOf(item.result, ROWS_ALONE, 9);
            const total = widths.reduce((sum, value) => sum + value, 0);
            // The table has the width of the page: its columns share what is left, or shrink
            const sized = widths.map(value => (value / total) * width);
            const head = () => {
                paint({ kind: "rect", x: left, y, w: width, h: 21, color: tint(brand.color, 0.1), radius: 4 });
                cells(titles, left, y + 6, sized, right, 9, true);
                y += 23;
            };
            room(CARD_HEAD + 23 + 18 * Math.min(3, rows.length));
            const under = underTitle(item.result);
            text(item.title, left, y + 4, width, 11, INK, { bold: true });
            if (under !== "") text(under, left, y + 18, width, 8, MUTED);
            y += under === "" ? 22 : 33;
            head();
            for (const row of rows) {
                if (y + 18 > bottom) {
                    addPage();
                    head();
                }
                cells(row, left, y + 4, sized, right, 9, false);
                y += 18;
                rule(left, y - 1, width, BORDER);
            }
            if (more !== null) {
                room(16);
                text(say(language, more, { n: rows.length }), left, y + 4, width, 8, MUTED);
                y += 14;
            }
            y += GAP;
        };

        // The first page: the brand, the title and its days
        doc.rect(0, 0, doc.page.width, 6).fill(brand.color);
        const logo = brand.logoIn(130, 36);
        if (logo !== null && report.logo) doc.image(report.logo.bytes, left, 30 + (36 - logo.h) / 2, { width: logo.w, height: logo.h });
        else {
            paint({ kind: "rect", x: left, y: 30, w: 36, h: 36, color: brand.color, radius: 8 });
            text(brand.letter, left, 40.5, 36, 18, brand.on, { bold: true, align: "center" });
        }
        const beside = left + (logo?.w ?? 36) + 12;
        text(report.owner, beside, 41, width - (beside - left) - 170, 12, INK, { bold: true });
        text(formatDate(report.date, language, report.zone), left + width - 160, 43, 160, 9, MUTED, { align: "right" });
        doc.font(bold).fontSize(23).fillColor(INK).text(draw(report.title), left, 88, { width });
        y = doc.y + 2;
        if (common !== null) {
            text(common, left, y, width, 10, MUTED);
            y += 16;
        }
        rule(left, y + 8, width);
        y += 22;

        for (const block of blocksOf(report, half - PAD * 2, { numbers: NUMBERS_A_ROW, bars: BARS_IN_HALF }, writerOf)) {
            if (block.kind === "numbers") cards(block.items, (width - GAP * (Math.max(2, block.items.length) - 1)) / Math.max(2, block.items.length));
            else if (block.kind === "pair") cards(block.items, half);
            else if (block.kind === "table") table(block.item);
            else chart(block.item);
        }

        const pages = doc.bufferedPageRange();
        for (let index = 0; index < pages.count; index++) {
            doc.switchToPage(index);
            // The foot is under the margin: without it pdfkit would add a page
            doc.page.margins.bottom = 0;
            const at = doc.page.height - 34;
            rule(left, at - 8, width);
            text([report.owner, ...(report.madeWith ? [say(language, "words.made_with", { app: report.madeWith })] : [])].join(" · "), left, at, width - 120, 8, MUTED);
            text(say(language, "words.page", { n: index + 1, total: pages.count }), left + width - 120, at, 120, 8, MUTED, { align: "right" });
        }
        doc.end();
    });
}
