import { EntityManager } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { DataImport } from "tenshi/entity/DataImport";
import { Upload } from "tenshi/entity/Upload";
import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { getFileStorage } from "tenshi/services/FileStorage/FileStorageFactory";
import { withTransaction } from "tenshi/persistance/Transaction";
import { runWithTenant, withoutTenant } from "tenshi/tenancy/TenantContext";
import { jobQueue, JobContext } from "tenshi/queue/JobQueue";
import { PermanentJobError } from "tenshi/queue/JobErrors";
import { OwnedTaskRepository } from "tenshi/uploads/OwnedTaskRepository";
import { UploadRepository } from "tenshi/uploads/UploadRepository";
import { uploadOwnerOf } from "tenshi/uploads/UploadSettings";
import { CsvColumn, CsvImporter, getCsvImporter } from "tenshi/imports/CsvImporters";
import { invalidText, notSavedText, requiredText } from "tenshi/imports/ImportTexts";
import { languageOfUser } from "tenshi/i18n/PersonLanguage";
import { CsvFormatError, readCsvRecords } from "tenshi/imports/CsvParser";
import { RuleError } from "@TenshiJS/errors/RuleError";
import { eventBus } from "tenshi/events/EventBus";
import { systemContext } from "tenshi/events/EventContext";

/*
    CSV imports with progress. POST /imports creates a row of data_imports and a job of the
    queue; the job reads the file of the storage as a stream (never the whole file in memory),
    builds and checks each row, and saves the good ones in batches of UPLOADS.IMPORT_BATCH_SIZE, each
    batch in its own transaction. The row of the import is the progress (bytes read, rows processed,
    imported and failed) and the report (the first UPLOADS.IMPORT_MAX_ERRORS wrong rows, with line and reason).

    A batch that the database refuses (a duplicate key, say) is tried again row by row, each in its own
    transaction, so only the really bad rows are reported. A job that finds its import "running" (the
    process died in the middle) does not start over, to never save a row twice: it ends it as failed.
*/

export const CSV_IMPORT_JOB = "tenshi:csv-import";

/** A refusal with the words of the API. */
export class ImportError extends RuleError<"NOT_FOUND" | "UNKNOWN_IMPORTER" | "SOURCE_NOT_READY" | "INVALID_COLUMNS" | "INVALID_FILE"> {}

/** The columns a person matched: field of the importer -> header of the file ("" = that field is not imported). */
export type ColumnChoice = Record<string, string>;

/**
 * The columns a person sent ({ "email": "E-mail address" }), checked against [importer]: every key a field of it, every
 * value a text of 200 characters at most. Null when none were sent. Throws INVALID_COLUMNS.
 */
export function readColumnChoice(importer: CsvImporter<any>, value: unknown): ColumnChoice | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== "object" || Array.isArray(value)) throw new ImportError("INVALID_COLUMNS", "columns must be an object: field -> header of the file");
    const fields = new Set(importer.columns.map(column => column.field));
    const choice: ColumnChoice = {};
    for (const [field, header] of Object.entries(value as Record<string, unknown>)) {
        if (!fields.has(field)) throw new ImportError("INVALID_COLUMNS", `The importer has no field "${field.slice(0, 100)}"`);
        if (typeof header !== "string" || header.length > 200) throw new ImportError("INVALID_COLUMNS", `The column of "${field.slice(0, 100)}" must be a header of the file`);
        choice[field] = header;
    }
    return choice;
}

/** The columns kept on an import row (JSON), or null. */
export function columnChoiceOf(text: string | null | undefined): ColumnChoice | null {
    if (!text) return null;
    try {
        const parsed = JSON.parse(text);
        return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as ColumnChoice : null;
    } catch {
        return null;
    }
}

/** One wrong row of the report. */
export interface RowProblem {
    line: number;
    errors: string[];
}

/** The header of a file normalized to compare it ("  E-Mail " -> "e-mail"). */
function headerKey(text: string): string {
    return text.trim().toLowerCase();
}

/** The names of the column a person reads on the screen, in every language it has: a file may use them as its headers. */
function namesOnScreen(column: CsvColumn): string[] {
    const label = column.label;
    if (label === undefined || label === null) return [];
    return typeof label === "string" ? [label] : Object.values(label).filter((text): text is string => typeof text === "string");
}

/**
 * Which field each position of a record fills, and the required columns the file lacks. A field the person matched
 * ([chosen]) takes that column of the file ("" = not imported); the others are found by their header, their aliases and
 * the name they have on the screen.
 */
export function mapHeader(importer: CsvImporter<any>, headers: string[], chosen: ColumnChoice | null = null): { positions: Array<{ index: number; column: CsvImporter<any>["columns"][number] }>; missing: string[] } {
    const byHeader = new Map(headers.map((header, index) => [headerKey(header), index]));
    const positions: Array<{ index: number; column: CsvImporter<any>["columns"][number] }> = [];
    const missing: string[] = [];
    // A header that is the name or an alias of a field is of that field, whatever another one is called on the screen
    const own = new Map<number, CsvColumn>();
    for (const column of importer.columns) {
        for (const name of [column.header, ...(column.aliases ?? [])].map(headerKey)) {
            const index = byHeader.get(name);
            if (index !== undefined) own.set(index, column);
        }
    }
    for (const column of importer.columns) {
        const picked = chosen !== null && Object.prototype.hasOwnProperty.call(chosen, column.field) ? chosen[column.field] : null;
        const names = picked !== null ? (picked.trim() === "" ? [] : [headerKey(picked)])
            : [column.header, ...(column.aliases ?? []), ...namesOnScreen(column)].map(headerKey);
        const found = names.map(name => byHeader.get(name)).find(index => index !== undefined && (picked !== null || !own.has(index) || own.get(index) === column));
        if (found !== undefined) {
            positions.push({ index: found, column });
        } else if (column.required) {
            missing.push(column.header);
        }
    }
    return { positions, missing };
}

/** A row from the fields of one record: the object, or what is wrong with it. */
export async function buildRow(importer: CsvImporter<any>, positions: ReturnType<typeof mapHeader>["positions"], fields: string[], language: string = "en"): Promise<{ row: Record<string, unknown> | null; errors: string[] }> {
    const row: Record<string, unknown> = {};
    const errors: string[] = [];
    for (const { index, column } of positions) {
        const text = (fields[index] ?? "").trim();
        if (text === "") {
            if (column.required) errors.push(requiredText(column, language));
            continue;
        }
        try {
            row[column.field] = column.parse ? column.parse(text) : text;
        } catch (error: any) {
            errors.push(invalidText(column, error?.message, language));
        }
    }
    if (errors.length === 0 && importer.validate) {
        errors.push(...((await importer.validate(row)) ?? []).map(message => String(message).slice(0, 200)));
    }
    return { row: errors.length === 0 ? row : null, errors };
}

/** Saves a batch of good rows in one transaction. */
async function saveBatch(importer: CsvImporter<any>, rows: Record<string, unknown>[], manager: EntityManager): Promise<void> {
    if (importer.saveBatch) {
        await importer.saveBatch(rows, manager);
        return;
    }
    const repository = new GenericRepository(importer.entity!).withManager(manager);
    for (const row of rows) {
        await repository.add(Object.assign(manager.create(importer.entity!), row));
    }
}

export class ImportService {
    constructor(private readonly repository: OwnedTaskRepository<DataImport> = new OwnedTaskRepository<DataImport>(DataImport),
                private readonly uploads: UploadRepository = new UploadRepository()) {}

    /**
     * Queues an import of the file of a finished upload of the user (its row id, or the id tus gave it: 3.1.17). [columns]:
     * the columns the person matched (phase 4); without them the columns are found by their headers. The job is a task of
     * the person (My tasks), titled with the name of the file.
     */
    async create(userId: string, importerName: string, uploadId: number | string, columns: unknown = null): Promise<DataImport> {
        const upload = await this.finishedUploadOf(userId, importerName, uploadId);
        const choice = readColumnChoice(getCsvImporter(importerName)!, columns);
        const owner = uploadOwnerOf(userId);
        const row = await this.repository.create({
            owner_id: owner.ownerId, tenant_id: owner.tenantId, user_id: userId, importer: importerName,
            source_key: upload.storage_key, status: "queued", total_bytes: upload.size,
            column_map: choice === null ? null : JSON.stringify(choice), file_name: upload.file_name,
        });
        await jobQueue.enqueue(CSV_IMPORT_JOB, { importId: row.id, tenantId: owner.tenantId }, {
            idempotencyKey: `${CSV_IMPORT_JOB}:${row.id}`,
            startedBy: { userId, organizationId: owner.tenantId }, title: upload.file_name,
        });
        return row;
    }

    /** The finished upload of [userId] an import of [importerName] reads (the preview reads it too). Throws ImportError. */
    async finishedUploadOf(userId: string, importerName: string, uploadId: number | string): Promise<Upload> {
        if (getCsvImporter(importerName) === null) {
            throw new ImportError("UNKNOWN_IMPORTER", `Unknown importer "${importerName.slice(0, 100)}"`);
        }
        const upload: Upload | null = await this.uploads.findByRef(uploadId);
        if (upload === null || upload.user_id !== userId) throw new ImportError("NOT_FOUND", "Upload not found");
        if (upload.status !== "complete") throw new ImportError("SOURCE_NOT_READY", "The upload is not finished");
        return upload;
    }

    async get(userId: string, scope: "own" | "all", id: number): Promise<DataImport> {
        const row = await this.repository.findVisible(id, scope === "all" ? null : userId);
        if (row === null) throw new ImportError("NOT_FOUND", "Import not found");
        return row;
    }

    list(userId: string, scope: "own" | "all", page: number, size: number) {
        return this.repository.list(scope === "all" ? null : userId, page, size);
    }

    /** The job: reads, checks and saves the file. */
    async run(importId: number, tenantId: string | null): Promise<void> {
        const row = await withoutTenant("csv import job: read the import", () => this.repository.findForJob(importId));
        if (row === null) throw new PermanentJobError(`The import ${importId} does not exist`);
        if (row.status === "running") {
            await this.repository.patch(row.id, { status: "failed", finished_at: new Date(), error_message: "The import was interrupted; send the file again" });
            await publishImportEnded("import.failed", row, { processed: Number(row.processed_rows ?? 0), imported: Number(row.imported_rows ?? 0), failed: Number(row.failed_rows ?? 0) });
            return;
        }
        if (row.status !== "queued") return;
        await runWithTenant(tenantId, () => this.execute(row));
    }

    private async execute(row: DataImport): Promise<void> {
        const config = ConfigManager.getInstance().getConfig().UPLOADS;
        const importer = getCsvImporter(row.importer);
        await this.repository.patch(row.id, { status: "running", started_at: new Date() });

        const problems: RowProblem[] = [];
        let processed = 0, imported = 0, failed = 0, readBytes = 0;
        const fail = (line: number, errors: string[]) => {
            failed++;
            if (problems.length < config.IMPORT_MAX_ERRORS) problems.push({ line, errors });
        };
        const report = (fields: Partial<DataImport> = {}) => this.repository.patch(row.id, {
            read_bytes: readBytes, processed_rows: processed, imported_rows: imported, failed_rows: failed,
            errors: problems.length > 0 ? JSON.stringify(problems) : null, ...fields,
        });

        try {
            if (importer === null) throw new ImportError("UNKNOWN_IMPORTER", `The importer "${row.importer}" is not registered`);
            const file = await getFileStorage().read(row.source_key);
            if (file === null) throw new ImportError("NOT_FOUND", "The file is not in the storage");

            const language = await languageOfUser(row.user_id);
            let mapping: ReturnType<typeof mapHeader> | null = null;
            let batch: Array<{ line: number; row: Record<string, unknown> }> = [];
            const flush = async () => {
                if (batch.length === 0) return;
                const pending = batch;
                batch = [];
                try {
                    await withTransaction(manager => saveBatch(importer, pending.map(item => item.row), manager));
                    imported += pending.length;
                } catch {
                    // Find the bad rows: each one in its own transaction
                    for (const item of pending) {
                        try {
                            await withTransaction(manager => saveBatch(importer, [item.row], manager));
                            imported++;
                        } catch (error: any) {
                            fail(item.line, [notSavedText(error, language)]);
                        }
                    }
                }
                await report();
            };

            for await (const { record, bytesRead } of readCsvRecords(file.stream, { delimiter: importer.delimiter })) {
                readBytes = bytesRead;
                if (mapping === null) {
                    mapping = mapHeader(importer, record.fields, columnChoiceOf(row.column_map));
                    if (mapping.missing.length > 0) {
                        throw new ImportError("NOT_FOUND", `The file has no column ${mapping.missing.join(", ")}`);
                    }
                    continue;
                }
                processed++;
                const built = await buildRow(importer, mapping.positions, record.fields, language);
                if (built.row === null) {
                    fail(record.line, built.errors);
                } else {
                    batch.push({ line: record.line, row: built.row });
                    if (batch.length >= config.IMPORT_BATCH_SIZE) await flush();
                }
            }
            if (mapping === null) throw new ImportError("NOT_FOUND", "The file is empty");
            await flush();
            readBytes = Math.max(readBytes, row.total_bytes);
            await report({ status: "completed", finished_at: new Date() });
            await publishImportEnded("import.finished", row, { processed, imported, failed });
        } catch (error: any) {
            const message = error instanceof CsvFormatError || error instanceof ImportError ? error.message : "The import failed while reading the file";
            await report({ status: "failed", finished_at: new Date(), error_message: message.slice(0, 300) });
            await publishImportEnded("import.failed", row, { processed, imported, failed });
        }
    }
}

/** Phase 4: an import ended (the outgoing webhooks listen): ids and counts, never the content of the file. */
async function publishImportEnded(event: "import.finished" | "import.failed", row: DataImport,
                                  counts: { processed: number; imported: number; failed: number }): Promise<void> {
    await eventBus.publish(event, {
        importId: Number(row.id), importer: row.importer, userId: String(row.user_id), organizationId: row.tenant_id ?? null,
        processedRows: counts.processed, importedRows: counts.imported, failedRows: counts.failed,
        context: { ...systemContext(), actorId: String(row.user_id) },
    });
}

let applicationService: ImportService | null = null;

export function importService(): ImportService {
    if (applicationService === null) applicationService = new ImportService();
    return applicationService;
}

/** Registers the job of the imports in the queue (module uploads). */
export function registerImportJob(queue: Pick<typeof jobQueue, "register">): void {
    queue.register(CSV_IMPORT_JOB, async (payload: { importId: number; tenantId: string | null }, _context: JobContext) => {
        await importService().run(payload.importId, payload.tenantId ?? null);
    }, { queue: "files" });
}
