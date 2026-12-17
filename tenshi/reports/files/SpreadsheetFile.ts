import { Language } from "tenshi/i18n/Languages";
import { currencyDecimals } from "tenshi/payments/Money";
import { wallTimeOf } from "tenshi/billing/Periods";
import { ReportColumn, ReportResult, ReportValue } from "tenshi/reports/ReportRunner";
import { columnTitle } from "tenshi/reports/ReportWords";
import { textsFor } from "tenshi/i18n/Texts";
import { XML_HEAD, xmlText, zipOf } from "tenshi/reports/files/Zip";

/*
    3.1.25: an answer of the reports as a file for a spreadsheet. CSV, and Excel with each cell of its type: the numbers add up,
    the dates sort, and a text is always a text: one that begins with "=" never runs as a formula (in the CSV it gets a ' in
    front, as the spreadsheets recommend; in Excel its cell says it is a text).
*/

const say = textsFor("reports");

export interface ReportSheet {
    title: string;
    result: ReportResult;
}

const amountOf = (value: number, currency: string) => value / 10 ** currencyDecimals(currency);

/** The currency of [row], when its amounts have one. */
function currencyOf(columns: ReportColumn[], row: ReportValue[]): string {
    const at = columns.findIndex(column => column.role === "currency");
    return at < 0 ? "USD" : String(row[at] ?? "USD");
}

const two = (value: number) => String(value).padStart(2, "0");

function csvCell(text: string): string {
    const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** The CSV of one answer, in UTF-8 with its mark so Excel reads the accents. */
export function csvFile({ result }: ReportSheet, language: Language): Buffer {
    const { columns } = result;
    const lines = [columns.map(column => csvCell(columnTitle(column, language))).join(",")];
    for (const row of result.rows) {
        lines.push(columns.map((column, index) => {
            const value = row[index];
            if (value === null) return "";
            if (typeof value === "number") return column.type === "money" ? amountOf(value, currencyOf(columns, row)).toFixed(currencyDecimals(currencyOf(columns, row))) : String(value);
            if (typeof value === "boolean") return csvCell(say(language, value ? "words.yes" : "words.no"));
            if (column.type === "date" && column.grain === null) {
                const at = wallTimeOf(new Date(value), result.zone);
                return `${at.year}-${two(at.month + 1)}-${two(at.day)} ${two(at.hour)}:${two(at.minute)}`;
            }
            return csvCell(value);
        }).join(","));
    }
    return Buffer.from(`\ufeff${lines.join("\r\n")}\r\n`, "utf8");
}

/** The formats of the cells, by their place in cellXfs of the styles. */
const STYLE = { general: 0, header: 1, day: 2, time: 3, month: 4, whole: 5, decimals: 6, money0: 7, money3: 8 } as const;
const STYLES = `${XML_HEAD}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + '<numFmts count="6"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd\\ hh:mm"/><numFmt numFmtId="166" formatCode="yyyy\\-mm"/>'
    + '<numFmt numFmtId="167" formatCode="#,##0"/><numFmt numFmtId="168" formatCode="#,##0.00"/><numFmt numFmtId="169" formatCode="#,##0.000"/></numFmts>'
    + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
    + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
    + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + `<cellXfs count="9">${[0, 0, 164, 165, 166, 167, 168, 167, 169].map((format, index) =>
        `<xf numFmtId="${format}" fontId="${index === STYLE.header ? 1 : 0}" fillId="0" borderId="0" xfId="0"${format === 0 ? "" : ' applyNumberFormat="1"'}${index === STYLE.header ? ' applyFont="1"' : ""}/>`).join("")}</cellXfs>`
    + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

/** "A", "Z", "AA"... */
function columnName(index: number): string {
    return index < 26 ? String.fromCharCode(65 + index) : columnName(Math.floor(index / 26) - 1) + String.fromCharCode(65 + (index % 26));
}

/** The number of days since 30 December 1899, how a spreadsheet keeps a date. */
const serialOf = (year: number, month: number, day: number, hour = 0, minute = 0) => Date.UTC(year, month, day, hour, minute) / 86_400_000 + 25_569;
const number = (ref: string, value: number, style: number) => `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
const textCell = (ref: string, value: string, style: number = STYLE.general) => `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlText(value.slice(0, 32_000))}</t></is></c>`;

function cellOf(ref: string, value: ReportValue, column: ReportColumn, currency: string, zone: string, language: Language): string {
    if (value === null) return "";
    if (typeof value === "boolean") return textCell(ref, say(language, value ? "words.yes" : "words.no"));
    if (typeof value === "number") {
        if (column.type !== "money") return number(ref, value, Number.isInteger(value) ? STYLE.whole : STYLE.decimals);
        const decimals = currencyDecimals(currency);
        return number(ref, amountOf(value, currency), decimals === 0 ? STYLE.money0 : decimals === 3 ? STYLE.money3 : STYLE.decimals);
    }
    if (column.type !== "date") return textCell(ref, value);
    if (column.grain === null) {
        const at = wallTimeOf(new Date(value), zone);
        return number(ref, serialOf(at.year, at.month, at.day, at.hour, at.minute), STYLE.time);
    }
    const [year, month = 1, day = 1] = value.split("-").map(Number);
    return column.grain === "year" ? number(ref, year, STYLE.general) : number(ref, serialOf(year, month - 1, day), column.grain === "month" ? STYLE.month : STYLE.day);
}

function sheetXml({ result }: ReportSheet, language: Language): string {
    const { columns, rows } = result;
    const last = columnName(columns.length - 1);
    const titles = columns.map(column => columnTitle(column, language));
    const widths = columns.map((column, index) => `<col min="${index + 1}" max="${index + 1}" width="${Math.min(50, Math.max(column.type === "text" ? 24 : 14, titles[index].length + 4))}" customWidth="1"/>`);
    const header = `<row r="1">${titles.map((title, index) => textCell(`${columnName(index)}1`, title, STYLE.header)).join("")}</row>`;
    const body = rows.map((row, line) => {
        const currency = currencyOf(columns, row);
        return `<row r="${line + 2}">${row.map((value, index) => cellOf(`${columnName(index)}${line + 2}`, value, columns[index], currency, result.zone, language)).join("")}</row>`;
    });
    return `${XML_HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${last}${rows.length + 1}"/>`
        + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
        + `<cols>${widths.join("")}</cols><sheetData>${header}${body.join("")}</sheetData><autoFilter ref="A1:${last}${rows.length + 1}"/></worksheet>`;
}

/** The names of the sheets: what Excel accepts (31 characters, without : \ / ? * [ ]), each one different. */
export function sheetNames(titles: string[]): string[] {
    const used = new Set<string>();
    return titles.map((title, index) => {
        const base = title.replace(/[:\\/?*[\]]/g, " ").replace(/\s+/g, " ").trim().replace(/^'+|'+$/g, "").slice(0, 31).trim() || `Sheet ${index + 1}`;
        let name = base;
        for (let copy = 2; used.has(name.toLowerCase()); copy++) name = `${base.slice(0, 31 - String(copy).length - 1)} ${copy}`;
        used.add(name.toLowerCase());
        return name;
    });
}

/** The Excel file of [sheets], one sheet each. */
export function xlsxFile(sheets: ReportSheet[], language: Language): Buffer {
    const names = sheetNames(sheets.map(sheet => sheet.title));
    const files = new Map<string, string>([
        ["[Content_Types].xml", `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
            + '<Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
            + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
            + sheets.map((_sheet, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("") + "</Types>"],
        ["_rels/.rels", `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
        ["xl/workbook.xml", `${XML_HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>`
            + names.map((name, index) => `<sheet name="${xmlText(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("") + "</sheets></workbook>"],
        ["xl/_rels/workbook.xml.rels", `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
            + sheets.map((_sheet, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")
            + `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
        ["xl/styles.xml", STYLES],
    ]);
    sheets.forEach((sheet, index) => files.set(`xl/worksheets/sheet${index + 1}.xml`, sheetXml(sheet, language)));
    return zipOf(files);
}
