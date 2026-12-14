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
import { CsvImporter, getCsvImporter } from "tenshi/imports/CsvImporters";
import { CsvFormatError, readCsvRecords } from "tenshi/imports/CsvParser";
import { RuleError } from "@TenshiJS/errors/RuleError";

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
export class ImportError extends RuleError<"NOT_FOUND" | "UNKNOWN_IMPORTER" | "SOURCE_NOT_READY"> {}

/** One wrong row of the report. */
export interface RowProblem {
    line: number;
    errors: string[];
}

/** The header of a file normalized to compare it ("  E-Mail " -> "e-mail"). */
function headerKey(text: string): string {
    return text.trim().toLowerCase();
}

/** Which field each position of a record fills, and the required columns the file lacks. */
export function mapHeader(importer: CsvImporter<any>, headers: string[]): { positions: Array<{ index: number; column: CsvImporter<any>["columns"][number] }>; missing: string[] } {
    const byHeader = new Map(headers.map((header, index) => [headerKey(header), index]));
    const positions: Array<{ index: number; column: CsvImporter<any>["columns"][number] }> = [];
    const missing: string[] = [];
    for (const column of importer.columns) {
        const names = [column.header, ...(column.aliases ?? [])].map(headerKey);
        const found = names.map(name => byHeader.get(name)).find(index => index !== undefined);
        if (found !== undefined) {
            positions.push({ index: found, column });
        } else if (column.required) {
            missing.push(column.header);
        }
    }
    return { positions, missing };
}

/** A row from the fields of one record: the object, or what is wrong with it. */
export async function buildRow(importer: CsvImporter<any>, positions: ReturnType<typeof mapHeader>["positions"], fields: string[]): Promise<{ row: Record<string, unknown> | null; errors: string[] }> {
    const row: Record<string, unknown> = {};
    const errors: string[] = [];
    for (const { index, column } of positions) {
        const text = (fields[index] ?? "").trim();
        if (text === "") {
            if (column.required) errors.push(`${column.header} is required`);
            continue;
        }
        try {
            row[column.field] = column.parse ? column.parse(text) : text;
        } catch (error: any) {
            errors.push(`${column.header}: ${String(error?.message ?? "is not valid").slice(0, 150)}`);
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

    /** Queues an import of the file of a finished upload of the user (its row id, or the id tus gave it: 3.1.17). */
    async create(userId: string, importerName: string, uploadId: number | string): Promise<DataImport> {
        if (getCsvImporter(importerName) === null) {
            throw new ImportError("UNKNOWN_IMPORTER", `Unknown importer "${importerName.slice(0, 100)}"`);
        }
        const upload: Upload | null = await this.uploads.findByRef(uploadId);
        if (upload === null || upload.user_id !== userId) throw new ImportError("NOT_FOUND", "Upload not found");
        if (upload.status !== "complete") throw new ImportError("SOURCE_NOT_READY", "The upload is not finished");

        const owner = uploadOwnerOf(userId);
        const row = await this.repository.create({
            owner_id: owner.ownerId, tenant_id: owner.tenantId, user_id: userId, importer: importerName,
            source_key: upload.storage_key, status: "queued", total_bytes: upload.size,
        });
        await jobQueue.enqueue(CSV_IMPORT_JOB, { importId: row.id, tenantId: owner.tenantId }, { idempotencyKey: `${CSV_IMPORT_JOB}:${row.id}` });
        return row;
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
                            fail(item.line, [`could not be saved: ${String(error?.message ?? "database error").slice(0, 150)}`]);
                        }
                    }
                }
                await report();
            };

            for await (const { record, bytesRead } of readCsvRecords(file.stream, { delimiter: importer.delimiter })) {
                readBytes = bytesRead;
                if (mapping === null) {
                    mapping = mapHeader(importer, record.fields);
                    if (mapping.missing.length > 0) {
                        throw new ImportError("NOT_FOUND", `The file has no column ${mapping.missing.join(", ")}`);
                    }
                    continue;
                }
                processed++;
                const built = await buildRow(importer, mapping.positions, record.fields);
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
        } catch (error: any) {
            const message = error instanceof CsvFormatError || error instanceof ImportError ? error.message : "The import failed while reading the file";
            await report({ status: "failed", finished_at: new Date(), error_message: message.slice(0, 300) });
        }
    }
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
