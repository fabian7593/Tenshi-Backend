import ConfigManager from "tenshi/config/ConfigManager";
import { getFileStorage } from "tenshi/services/FileStorage/FileStorageFactory";
import { CsvImporter, getCsvImporter, importerText } from "tenshi/imports/CsvImporters";
import { CsvFormatError, readCsvRecords } from "tenshi/imports/CsvParser";
import { buildRow, ColumnChoice, ImportError, importService, mapHeader, readColumnChoice, RowProblem } from "tenshi/imports/ImportService";

/*
    The preview of an import (phase 4, the third of its four steps): before anything is saved, the file is read up to
    UPLOADS.IMPORT_PREVIEW_ROWS rows with the columns the person matched, and every row is built and checked as the import
    will do it. The answer says which column fills which field (suggested by the headers when the person chose none), the
    required fields without a column, how many rows are good and which would fail and why. Nothing is written.

    What the preview cannot know: a row the database refuses when it is saved (a duplicate the importer does not check in
    its validate). The import reports those too.
*/

/** The wrong rows the preview lists (the counts are exact up to the rows it reads). */
export const PREVIEW_PROBLEMS = 50;
/** The good rows it shows as an example. */
export const PREVIEW_SAMPLE = 5;
/** The characters of a value of the example. */
const SAMPLE_CHARS = 100;

export interface ImportPreviewColumn {
    field: string;
    label: string;
    required: boolean;
    /** The header of the file that fills it, or null (none matches, or the person chose not to import it) */
    header: string | null;
}

export interface ImportPreview {
    importer: string;
    /** The headers of the file, in their order */
    headers: string[];
    columns: ImportPreviewColumn[];
    /** The required fields without a column: the import cannot start until they have one */
    missing: string[];
    /** Rows read (not counting the header) */
    rows_checked: number;
    /** true when the whole file was read; false when it has more rows than the preview reads */
    complete: boolean;
    good_rows: number;
    failed_rows: number;
    /** The first wrong rows: the line of the file and what is wrong */
    problems: RowProblem[];
    /** The first good rows, field -> the text of the file */
    sample: Array<{ line: number; values: Record<string, string> }>;
}

/** The preview of [stream] (the CSV) with [importer] and the columns [chosen]. */
export async function previewRecords(importer: CsvImporter<any>, stream: AsyncIterable<Buffer | string>, chosen: ColumnChoice | null,
                                     language: string, maxRows: number): Promise<ImportPreview> {
    const preview: ImportPreview = {
        importer: importer.name, headers: [], columns: [], missing: [], rows_checked: 0, complete: true,
        good_rows: 0, failed_rows: 0, problems: [], sample: [],
    };
    let mapping: ReturnType<typeof mapHeader> | null = null;
    try {
        for await (const { record } of readCsvRecords(stream, { delimiter: importer.delimiter })) {
            if (mapping === null) {
                preview.headers = record.fields.map(header => header.trim());
                mapping = mapHeader(importer, record.fields, chosen);
                const byField = new Map(mapping.positions.map(position => [position.column.field, preview.headers[position.index] ?? null]));
                preview.columns = importer.columns.map(column => ({
                    field: column.field, label: importerText(column.label, language, column.header),
                    required: column.required === true, header: byField.get(column.field) ?? null,
                }));
                preview.missing = importer.columns.filter(column => column.required && !byField.has(column.field)).map(column => column.field);
                // Without a required column no row can be built: the person matches it first
                if (preview.missing.length > 0) {
                    preview.complete = false;
                    break;
                }
                continue;
            }
            if (preview.rows_checked >= maxRows) {
                preview.complete = false;
                break;
            }
            preview.rows_checked++;
            const built = await buildRow(importer, mapping.positions, record.fields, language);
            if (built.row === null) {
                preview.failed_rows++;
                if (preview.problems.length < PREVIEW_PROBLEMS) preview.problems.push({ line: record.line, errors: built.errors });
            } else {
                preview.good_rows++;
                if (preview.sample.length < PREVIEW_SAMPLE) {
                    const values: Record<string, string> = {};
                    for (const { index, column } of mapping.positions) values[column.field] = (record.fields[index] ?? "").trim().slice(0, SAMPLE_CHARS);
                    preview.sample.push({ line: record.line, values });
                }
            }
        }
    } catch (error) {
        if (error instanceof CsvFormatError) throw new ImportError("INVALID_FILE", `The file is not a valid CSV: ${error.message}`);
        throw error;
    }
    if (mapping === null) throw new ImportError("INVALID_FILE", "The file is empty");
    return preview;
}

/** POST /imports/preview: the preview of a finished upload of [userId] with [importerName]. */
export async function previewImport(userId: string, importerName: string, uploadId: number | string, columns: unknown, language: string): Promise<ImportPreview> {
    const upload = await importService().finishedUploadOf(userId, importerName, uploadId);
    const importer = getCsvImporter(importerName)!;
    const chosen = readColumnChoice(importer, columns);
    const file = await getFileStorage().read(upload.storage_key);
    if (file === null) throw new ImportError("NOT_FOUND", "The file is not in the storage");
    return previewRecords(importer, file.stream as AsyncIterable<Buffer | string>, chosen, language, ConfigManager.getInstance().getConfig().UPLOADS.IMPORT_PREVIEW_ROWS);
}
