import { DataImport } from "tenshi/entity/DataImport";
import { getFileStorage } from "tenshi/services/FileStorage/FileStorageFactory";
import { getCsvImporter } from "tenshi/imports/CsvImporters";
import { CsvRecord, readCsvRecords } from "tenshi/imports/CsvParser";
import { errorHeaders } from "tenshi/imports/ImportTexts";
import { RowProblem } from "tenshi/imports/ImportService";
import { languageOfUser } from "tenshi/i18n/PersonLanguage";

/*
    "Download the rows with errors" (phase 4): the rows of the file that an import reported as wrong, as they were in the
    file, with one more column that says what is wrong. The person fixes them and imports this same file again.

    The rows come from the file in the storage (read again as a stream, up to the last wrong line); when the file is no
    longer there, the file has only the line and the problem. Only the wrong rows the import kept are here
    (UPLOADS.IMPORT_MAX_ERRORS).
*/

/**
 * A cell of the file: quoted when it holds the delimiter, a quote or a line break, and never a formula when it is opened
 * in a spreadsheet (a text that starts with = + @ or a tab gets a ' in front; a "-" too, unless it is a number).
 */
export function csvCell(value: string, delimiter: string = ","): string {
    let text = value;
    if (/^[=+@\t\r]/.test(text) || (/^-/.test(text) && !/^-\d+([.,]\d+)?$/.test(text))) text = `'${text}`;
    return text.includes(delimiter) || /["\r\n]/.test(text) ? `"${text.replace(/"/g, "\"\"")}"` : text;
}

/** The wrong rows an import kept (its column errors), or none. */
export function problemsOf(row: Pick<DataImport, "errors">): RowProblem[] {
    try {
        const parsed = row.errors ? JSON.parse(row.errors) : [];
        return Array.isArray(parsed) ? parsed.filter(item => Number.isInteger(item?.line) && Array.isArray(item?.errors)) : [];
    } catch {
        return [];
    }
}

/** The text of the file: the header and the wrong [records] with their problems, or the line and the problem without the file. */
export function errorsCsv(header: string[] | null, records: CsvRecord[], problems: RowProblem[], delimiter: string = ",", language: string = "en"): string {
    const headers = errorHeaders(language);
    const reasons = new Map(problems.map(problem => [problem.line, problem.errors.join("; ")]));
    const lines: string[] = [];
    if (header === null) {
        lines.push([headers.line, headers.problem].join(delimiter));
        for (const problem of problems) lines.push([String(problem.line), csvCell(problem.errors.join("; "), delimiter)].join(delimiter));
    } else {
        lines.push([...header, headers.problem].map(cell => csvCell(cell, delimiter)).join(delimiter));
        for (const record of records) {
            const fields = [...record.fields];
            while (fields.length < header.length) fields.push("");
            lines.push([...fields, reasons.get(record.line) ?? ""].map(cell => csvCell(cell, delimiter)).join(delimiter));
        }
    }
    // A BOM: a spreadsheet opens the accents right
    return `\uFEFF${lines.join("\r\n")}\r\n`;
}

/** The name of the file: "customers.csv" -> "customers-errors.csv". */
export function errorsFileName(fileName: string | null): string {
    const base = (fileName ?? "import").replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/[^\w.\- ]+/g, "_").trim().slice(0, 100) || "import";
    return `${base}-errors.csv`;
}

/** The file of the rows with errors of [row]. */
export async function importErrorsFile(row: DataImport): Promise<{ name: string; text: string }> {
    const problems = problemsOf(row);
    // The rows with errors come back separated like the file they came from, so the same spreadsheet opens them
    let delimiter = getCsvImporter(row.importer)?.delimiter ?? ",";
    const name = errorsFileName(row.file_name);
    const language = await languageOfUser(row.user_id);
    const file = problems.length === 0 ? null : await getFileStorage().read(row.source_key).catch(() => null);
    if (file === null) return { name, text: errorsCsv(problems.length === 0 ? [] : null, [], problems, delimiter, language) };

    const wanted = new Set(problems.map(problem => problem.line));
    const last = Math.max(...wanted);
    let header: string[] | null = null;
    const records: CsvRecord[] = [];
    try {
        for await (const { record, delimiter: used } of readCsvRecords(file.stream as AsyncIterable<Buffer | string>, { delimiter: getCsvImporter(row.importer)?.delimiter })) {
            delimiter = used;
            if (header === null) {
                header = record.fields;
                continue;
            }
            if (wanted.has(record.line)) records.push(record);
            if (record.line >= last) break;
        }
    } catch {
        // A file that cannot be read again: the line and the problem are still useful
        return { name, text: errorsCsv(null, [], problems, delimiter, language) };
    }
    return { name, text: errorsCsv(header, records, problems, delimiter, language) };
}
