import { Language } from "tenshi/i18n/Languages";
import { localeOf } from "tenshi/i18n/Formats";
import { textsFor } from "tenshi/i18n/Texts";
import { currencyDecimals } from "tenshi/payments/Money";
import { ReportResult, ReportValue } from "tenshi/reports/ReportRunner";

/*
    3.1.25: the drawing of an answer (a number, a line, bars) as simple shapes in a box, in points. The PDF and the
    PowerPoint draw the same shapes, so both say the same. One scale, always from 0; thin marks; the colors in their fixed
    order, checked for who does not tell some colors apart; the texts never take the color of a series.
*/

export type Shape =
    | { kind: "rect"; x: number; y: number; w: number; h: number; color: string; radius?: number; border?: string }
    | { kind: "area"; points: Array<[number, number]>; color: string }
    | { kind: "line"; points: Array<[number, number]>; color: string; width: number }
    | { kind: "dot"; x: number; y: number; r: number; color: string }
    | { kind: "text"; x: number; y: number; w: number; text: string; size: number; color: string; bold?: boolean; align?: "left" | "center" | "right" };

export interface Box { x: number; y: number; w: number; h: number }
/** How a value is written in this file (a PDF may need the code of a currency instead of its sign). */
export type ValueWriter = (row: ReportValue[], index: number) => string;

export const INK = "#191919";
export const MUTED = "#666666";
export const HAIRLINE = "#dddddd";
/** The line around a card and the ground behind a head of a table. */
export const BORDER = "#e2e5ea";
const SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac"];
/** More bars than these are read in the table. */
export const MAX_BARS = 12;
/** The part of a chart of bars the names may take. */
const NAME_SHARE = 0.4;

const say = textsFor("reports");

/** The color of a chart with one series: the one of the company when it can be seen on white, else the first one. */
export function mainColor(accent: string | null): string {
    if (accent === null || !/^#[0-9a-f]{6}$/i.test(accent)) return SERIES[0];
    const [r, g, b] = [1, 3, 5].map(at => parseInt(accent.slice(at, at + 2), 16) / 255).map(value => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) >= 2.5 ? accent : SERIES[0];
}

const channels = (color: string) => [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16));

/** [color] mixed with white: 0 is white, 1 the color itself. */
export function tint(color: string, amount: number): string {
    return `#${channels(color).map(value => Math.round(255 - (255 - value) * amount).toString(16).padStart(2, "0")).join("")}`;
}

/** The color of a text written on [color]: white, or the ink when white would not be read well. */
export function onColor(color: string): string {
    const [r, g, b] = channels(color).map(value => value / 255).map(value => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) >= 2.5 ? "#ffffff" : INK;
}

/** About how wide [text] is at [size]: a letter is half of its height, one of Chinese or Japanese all of it. */
export function widthOf(text: string, size: number): number {
    let units = 0;
    for (const char of text) units += (char.codePointAt(0) as number) > 0x2e7f ? 1 : /[A-ZMW@%]/.test(char) ? 0.68 : /[il.,:;' ]/.test(char) ? 0.28 : 0.53;
    return units * size;
}

/** [text] cut to [width] with "…". */
export function fitted(text: string, size: number, width: number): string {
    if (widthOf(text, size) <= width) return text;
    const chars = [...text];
    while (chars.length > 1 && widthOf(`${chars.join("")}…`, size) > width) chars.pop();
    return `${chars.join("").trimEnd()}…`;
}

/** A clean top for the axis (1, 2, 5, 10, 20...) and its steps. */
export function niceScale(max: number, whole: boolean): { top: number; ticks: number[] } {
    if (!(max > 0)) return { top: 1, ticks: [0, 1] };
    const raw = max / 4;
    const power = 10 ** Math.floor(Math.log10(raw));
    const step = Math.max(([1, 2, 2.5, 5, 10].find(item => item * power >= raw - 1e-9) ?? 10) * power, whole ? 1 : 0);
    const count = Math.ceil(max / step - 1e-9);
    return { top: step * count, ticks: Array.from({ length: count + 1 }, (_value, index) => index * step) };
}

interface Plan {
    group: number[];
    measure: number;
    currency: number;
    currencies: string[];
}

function planOf(result: ReportResult): Plan {
    const { columns, rows } = result;
    const currency = columns.findIndex(column => column.role === "currency");
    return {
        group: columns.map((_column, index) => index).filter(index => columns[index].role === "group"), measure: columns.findIndex(column => column.role === "measure"), currency,
        currencies: currency < 0 ? [] : [...new Set(rows.map(row => String(row[currency] ?? "")))],
    };
}

/** The numbers of an axis: whole under a million ("20,000"), short over it ("2M"); an amount, in the units of its currency. */
function axisWriter(result: ReportResult, plan: Plan, top: number, language: Language): (value: number) => string {
    const decimals = plan.currency < 0 ? 0 : currencyDecimals(plan.currencies[0] ?? "USD");
    const big = top / 10 ** decimals >= 1_000_000;
    const format = new Intl.NumberFormat(localeOf(language), big ? { notation: "compact", maximumFractionDigits: 1 } : { maximumFractionDigits: 2 });
    return value => format.format(value / 10 ** decimals);
}

function numberShapes(result: ReportResult, box: Box, write: ValueWriter, language: Language): Shape[] {
    const plan = planOf(result);
    const rows = result.rows.length > 0 ? result.rows.slice(0, 4) : [result.columns.map((): ReportValue => null)];
    const size = rows.length > 1 ? 18 : 26;
    return rows.flatMap((row, index): Shape[] => {
        const y = box.y + index * (size + 18);
        const before = (result.previous ?? []).find(item => plan.currency < 0 || item[plan.currency] === row[plan.currency]);
        return [
            { kind: "text", x: box.x, y, w: box.w, text: result.columns.map((_column, at) => at).filter(at => at !== plan.currency).map(at => write(row, at)).join("   "), size, color: INK, bold: true },
            ...(before === undefined || before[plan.measure] === null ? [] : beforeShapes(Number(row[plan.measure] ?? 0), Number(before[plan.measure]),
                say(language, "words.before", { value: write(before, plan.measure) }), { x: box.x, y: y + size * 1.3, w: box.w, h: 12 }, language)),
        ];
    });
}

/** How a number changed: an arrow and the percent, and what it was. The ink is the same up and down: more is not always better. */
function beforeShapes(now: number, before: number, said: string, box: Box, language: Language): Shape[] {
    const size = 8.5;
    const change = before > 0 ? (now - before) / before : 0;
    const text = change === 0 ? said
        : `${new Intl.NumberFormat(localeOf(language), { style: "percent", maximumFractionDigits: 0 }).format(Math.abs(change))} · ${said}`;
    const [x, y] = [box.x, box.y + 2.5];
    const arrow: Array<[number, number]> = change > 0 ? [[x, y + 6], [x + 3.5, y], [x + 7, y + 6]] : [[x, y], [x + 3.5, y + 6], [x + 7, y]];
    return [
        ...(change === 0 ? [] : [{ kind: "area" as const, points: arrow, color: INK }]),
        { kind: "text", x: box.x + (change === 0 ? 0 : 11), y: box.y, w: box.w - (change === 0 ? 0 : 11), size, color: MUTED, text: fitted(text, size, box.w - 11) },
    ];
}

function barShapes(result: ReportResult, box: Box, write: ValueWriter, language: Language, color: string): Shape[] {
    const plan = planOf(result);
    const shown = result.rows.slice(0, MAX_BARS);
    const max = Math.max(0, ...shown.map(row => Number(row[plan.measure] ?? 0)));
    const left = result.rows.length - shown.length;
    const slot = Math.min(26, (box.h - (left > 0 ? 16 : 0)) / Math.max(1, shown.length));
    const thick = Math.min(12, slot * 0.6);
    const size = Math.min(10, slot * 0.6);
    const names = shown.map(row => [...plan.group, ...(plan.currencies.length > 1 ? [plan.currency] : [])].map(index => write(row, index)).join(" · "));
    const values = shown.map(row => write(row, plan.measure));
    const nameWidth = Math.min(box.w * NAME_SHARE, Math.max(...names.map(name => widthOf(name, size)), 30) + 4);
    const valueWidth = Math.max(...values.map(value => widthOf(value, size)), 20) + 8;
    const room = box.w - nameWidth - valueWidth - 10;
    const shapes = shown.flatMap((row, index): Shape[] => {
        const y = box.y + index * slot;
        const value = Math.max(0, Number(row[plan.measure] ?? 0));
        const width = max === 0 ? 0 : (value / max) * room;
        return [
            { kind: "text", x: box.x, y: y + (slot - size * 1.2) / 2, w: nameWidth, text: fitted(names[index], size, nameWidth), size, color: INK },
            ...(width > 0 ? [{ kind: "rect" as const, x: box.x + nameWidth + 10, y: y + (slot - thick) / 2, w: Math.max(1, width), h: thick, color, radius: 2.5 }] : []),
            { kind: "text", x: box.x + nameWidth + 10 + width + 4, y: y + (slot - size * 1.2) / 2, w: valueWidth, text: values[index], size, color: INK },
        ];
    });
    if (left > 0) shapes.push({ kind: "text", x: box.x, y: box.y + shown.length * slot + 3, w: box.w, text: say(language, "words.more_rows", { n: left }), size: 9, color: MUTED });
    return shapes;
}

/** Along the time: a line per series, or columns for one. */
function timeShapes(result: ReportResult, box: Box, write: ValueWriter, language: Language, accent: string): Shape[] {
    const plan = planOf(result);
    const time = plan.group.find(index => result.columns[index].grain !== null) as number;
    const others = [...plan.group.filter(index => index !== time), ...(plan.currencies.length > 1 ? [plan.currency] : [])];
    const rows = result.rows.filter(row => row[time] !== null);
    const dates = [...new Set(rows.map(row => String(row[time])))].sort();
    const series = new Map<string, { total: number; values: Map<string, number | null> }>();
    for (const row of rows) {
        const name = others.map(index => write(row, index)).join(" · ");
        const one = series.get(name) ?? { total: 0, values: new Map<string, number | null>() };
        one.values.set(String(row[time]), row[plan.measure] === null ? null : Number(row[plan.measure]));
        one.total += Number(row[plan.measure] ?? 0);
        series.set(name, one);
    }
    const shown = [...series.entries()].sort((a, b) => b[1].total - a[1].total).slice(0, SERIES.length);
    const left = series.size - shown.length;
    const values = shown.flatMap(([, one]) => [...one.values.values()].filter((value): value is number => value !== null));
    const measure = result.columns[plan.measure];
    const { top, ticks } = niceScale(Math.max(0, ...values), measure.type !== "money" && values.every(Number.isInteger));
    const axis = axisWriter(result, plan, top, language);
    const shapes: Shape[] = [];
    let head = box.y;
    if (shown.length > 1) {
        let x = box.x;
        for (const [index, [name]] of shown.entries()) {
            const label = fitted(name, 9, 130);
            const width = widthOf(label, 9) + 26;
            if (x + width > box.x + box.w) {
                x = box.x;
                head += 14;
            }
            shapes.push({ kind: "rect", x, y: head + 2, w: 8, h: 8, color: SERIES[index] }, { kind: "text", x: x + 12, y: head, w: width - 10, text: label, size: 9, color: INK });
            x += width;
        }
        head += 18;
    }
    const axisWidth = Math.max(...ticks.map(tick => widthOf(axis(tick), 8))) + 8;
    const plot = { x: box.x + axisWidth, y: head + 5, w: box.w - axisWidth - 4, h: box.y + box.h - head - 5 - 18 - (left > 0 ? 12 : 0) };
    const yOf = (value: number) => plot.y + plot.h - (Math.max(0, value) / top) * plot.h;
    const slot = plot.w / Math.max(1, dates.length);
    const xOf = (index: number) => plot.x + slot * (index + 0.5);
    for (const tick of ticks) {
        shapes.push({ kind: "line", points: [[plot.x, yOf(tick)], [plot.x + plot.w, yOf(tick)]], color: HAIRLINE, width: tick === 0 ? 1 : 0.5 },
            { kind: "text", x: box.x, y: yOf(tick) - 5, w: axisWidth - 6, text: axis(tick), size: 8, color: MUTED, align: "right" });
    }
    const labels = dates.map(date => write(result.columns.map((_column, index): ReportValue => (index === time ? date : null)), time));
    const every = Math.max(1, Math.ceil((Math.max(...labels.map(label => widthOf(label, 8)), 1) + 10) / slot));
    for (let index = dates.length - 1; index >= 0; index -= every) {
        const width = widthOf(labels[index], 8) + 6;
        const x = Math.min(Math.max(box.x, xOf(index) - width / 2), box.x + box.w - width);
        shapes.push({ kind: "text", x, y: plot.y + plot.h + 4, w: width, text: labels[index], size: 8, color: MUTED, align: "center" });
    }
    // One date alone has no line: a dot in the air says nothing, a column does (the same choice as the page)
    if (result.chart === "bar" || (dates.length === 1 && shown.length === 1)) {
        const thick = Math.min(22, Math.max(1, slot - 2));
        dates.forEach((date, index) => {
            const value = shown[0][1].values.get(date) ?? 0;
            if (value > 0) shapes.push({ kind: "rect", x: xOf(index) - thick / 2, y: yOf(value), w: thick, h: plot.y + plot.h - yOf(value), color: accent, radius: 2 });
        });
    } else {
        for (const [order, [, one]] of shown.entries()) {
            const color = shown.length === 1 ? accent : SERIES[order];
            // A date without a value (an average of nothing) is a gap, never a 0
            let points: Array<[number, number]> = [];
            const close = () => {
                // One series alone has a light ground under its line
                if (points.length > 1 && shown.length === 1) {
                    const floor = plot.y + plot.h;
                    shapes.push({ kind: "area", points: [[points[0][0], floor], ...points, [points[points.length - 1][0], floor]], color: tint(color, 0.1) });
                }
                if (points.length > 1) shapes.push({ kind: "line", points, color, width: 2 });
                else if (points.length === 1) shapes.push({ kind: "dot", x: points[0][0], y: points[0][1], r: 3, color });
                points = [];
            };
            dates.forEach((date, index) => {
                const value = one.values.get(date) ?? null;
                if (value === null) close();
                else points.push([xOf(index), yOf(value)]);
            });
            const end = points[points.length - 1];
            close();
            if (end !== undefined) shapes.push({ kind: "dot", x: end[0], y: end[1], r: 3.5, color });
        }
    }
    if (left > 0) shapes.push({ kind: "text", x: box.x, y: box.y + box.h - 11, w: box.w, text: say(language, "words.more_rows", { n: left }), size: 9, color: MUTED });
    return shapes;
}

/** How much height [result] needs, up to [most]: a few bars do not leave a hole under them. */
export function chartHeight(result: ReportResult, most: number): number {
    if (result.chart === "number") return result.rows.length > 1 ? Math.min(4, result.rows.length) * 36 : (result.previous ?? []).length > 0 ? 48 : 32;
    if (result.chart !== "bar" || result.columns.some(column => column.role === "group" && column.grain !== null)) return most;
    return Math.min(most, Math.min(result.rows.length, MAX_BARS) * 26 + (result.rows.length > MAX_BARS ? 16 : 0));
}

/** Whether the bars of [result] say everything in a box [width] wide: every row has its bar and no name is cut. */
export function barsSayAll(result: ReportResult, width: number, write: ValueWriter): boolean {
    if (result.chart !== "bar" || result.rows.length === 0 || result.rows.length > MAX_BARS || result.truncated) return false;
    const plan = planOf(result);
    if (plan.group.some(index => result.columns[index].grain !== null) || result.columns.filter(column => column.role === "measure").length > 1) return false;
    return result.rows.every(row => widthOf([...plan.group, ...(plan.currencies.length > 1 ? [plan.currency] : [])].map(index => write(row, index)).join(" · "), 10) + 4 <= width * NAME_SHARE);
}

/** The shapes of [result] in [box], or null when it is a table (or has nothing to draw). */
export function chartShapes(result: ReportResult, box: Box, write: ValueWriter, language: Language, accent: string | null): Shape[] | null {
    if (result.chart === "number") return numberShapes(result, box, write, language);
    if (result.chart === "table" || result.rows.length === 0) return null;
    const byTime = result.columns.some(column => column.role === "group" && column.grain !== null);
    return byTime ? timeShapes(result, box, write, language, mainColor(accent)) : barShapes(result, box, write, language, mainColor(accent));
}
