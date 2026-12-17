import { Language } from "tenshi/i18n/Languages";
import { ReportResult, ReportValue } from "tenshi/reports/ReportRunner";
import { rangeText } from "tenshi/reports/ReportWords";
import { ValueWriter, barsSayAll, mainColor, onColor } from "tenshi/reports/files/ReportChart";

/** The logo of who the file is of, as a PDF and a PowerPoint can carry it (a WebP image is not one of them). */
export interface ReportLogo {
    bytes: Buffer;
    type: "png" | "jpeg";
    width: number;
    height: number;
}

export interface ReportItem { title: string; result: ReportResult }

/** What a PDF or a PowerPoint of the reports has: its title, whose it is and its charts. */
export interface ReportDocument {
    title: string;
    /** The company (or the name of the application) */
    owner: string;
    /** The color of the company ("#1a7f5a"), or null */
    accent: string | null;
    /** Its logo; without one its place has the first letter of its name in its color */
    logo?: ReportLogo | null;
    /** The name of the application, written small in the foot; null or absent: not written (white label, or it is the owner) */
    madeWith?: string | null;
    language: Language;
    /** When it was asked, and the clock of its days */
    date: Date;
    zone: string;
    items: ReportItem[];
}

/** How the owner of a file is drawn: the colors of the brand, its letter and the size of its logo inside a box. */
export function brandOf(report: ReportDocument): { color: string; on: string; letter: string; logoIn(width: number, height: number): { w: number; h: number } | null } {
    const color = mainColor(report.accent);
    const logo = report.logo ?? null;
    return {
        color, on: onColor(color), letter: ([...report.owner.trim()][0] ?? "·").toUpperCase(),
        logoIn: (width, height) => {
            if (logo === null || !(logo.width > 0) || !(logo.height > 0)) return null;
            const scale = Math.min(width / logo.width, height / logo.height);
            return { w: logo.width * scale, h: logo.height * scale };
        },
    };
}

/** The days every chart of [report] is about, when they are the same ones (null: each chart says its own). */
export function commonRange(report: ReportDocument): string | null {
    const ranges = new Set(report.items.map(item => rangeText(item.result.range, report.language)));
    return ranges.size === 1 ? [...ranges][0] : null;
}

/** A piece of a page: numbers in a row, two charts of bars side by side, one chart, or one table. */
export type ReportBlock =
    | { kind: "numbers"; items: ReportItem[] }
    | { kind: "pair"; items: ReportItem[] }
    | { kind: "chart" | "table"; item: ReportItem };

/** The charts of [report] as the pieces of its pages, in their order. [half]: how wide a chart is in half of a page. */
export function blocksOf(report: ReportDocument, half: number, most: { numbers: number; bars: number }, writerOf: (result: ReportResult) => ValueWriter): ReportBlock[] {
    const blocks: ReportBlock[] = [];
    const small = ({ result }: ReportItem) => result.rows.length <= most.bars && barsSayAll(result, half, writerOf(result));
    for (const item of report.items) {
        const last = blocks[blocks.length - 1];
        if (item.result.chart === "number" && item.result.rows.length > 0) {
            if (last?.kind === "numbers" && last.items.length < most.numbers) last.items.push(item);
            else blocks.push({ kind: "numbers", items: [item] });
        } else if (last?.kind === "chart" && small(last.item) && small(item)) {
            blocks[blocks.length - 1] = { kind: "pair", items: [last.item, item] };
        } else blocks.push({ kind: item.result.chart === "table" && item.result.rows.length > 0 ? "table" : "chart", item });
    }
    return blocks;
}

/**
 * The rows of [result] a file to read has room for: the first ones, or the last ones of a chart by date, which are what the
 * person looks for in a long period. [left]: the text that says there are more (null: they are all here).
 */
export function rowsFor(result: ReportResult, most: number): { rows: ReportValue[][]; left: "words.first_rows" | "words.last_rows" | null } {
    if (result.rows.length <= most) return { rows: result.rows, left: result.truncated ? "words.first_rows" : null };
    // Cut by the database too: its last rows are not the last ones of the period
    const byDate = !result.truncated && result.columns[0].role === "group" && result.columns[0].grain !== null;
    return byDate ? { rows: result.rows.slice(-most), left: "words.last_rows" } : { rows: result.rows.slice(0, most), left: "words.first_rows" };
}
