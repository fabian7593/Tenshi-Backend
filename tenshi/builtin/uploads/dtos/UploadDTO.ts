import { Upload } from "@TenshiJS/entity/Upload";
import { DataImport } from "@TenshiJS/entity/DataImport";
import { TextExtraction } from "@TenshiJS/entity/TextExtraction";
import { TUS_PATH } from "@TenshiJS/uploads/TusServer";
import { columnChoiceOf } from "@TenshiJS/imports/ImportService";

/*
    How the uploads, the imports and the extractions are answered. Never the storage key (it is a
    path of the storage), and never the text of an extraction in a list (it can be very large).
*/

function iso(date: Date | null): string | null {
    return date === null || date === undefined ? null : new Date(date).toISOString();
}

/** The percentage of [done] over [total], with 2 decimals (100 when there is nothing to do). */
/** The id tus gives an upload: the end of its address (letters, digits, "-" and "_"). */
const TUS_UPLOAD_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * 3.1.17: the upload a body names in `upload_id`: its row id (a whole number, as GET /uploads says it) or the id tus
 * gave it (the end of the address the upload answered). A client that only made the upload knows the second one.
 * Null when it is neither.
 */
export function readUploadRef(value: unknown): number | string | null {
    if (typeof value === "number") return Number.isInteger(value) && value >= 1 ? value : null;
    if (typeof value !== "string") return null;
    const text = value.trim();
    if (/^[1-9][0-9]{0,9}$/.test(text)) return Number(text);
    return TUS_UPLOAD_ID.test(text) ? text : null;
}

export function percentOf(done: number, total: number): number {
    return total > 0 ? Math.min(100, Math.round((done / total) * 10000) / 100) : 100;
}

export function uploadToResponse(upload: Upload): Record<string, unknown> {
    return {
        id: upload.id,
        upload_id: upload.upload_id,
        name: upload.file_name,
        content_type: upload.content_type,
        size: upload.size,
        bytes_received: upload.bytes_received,
        percent: upload.status === "complete" ? 100 : percentOf(upload.bytes_received, upload.size),
        status: upload.status,
        checksum: upload.checksum,
        target: upload.target,
        target_id: upload.target_id,
        error: upload.error_message,
        // Where a client continues it (HEAD asks the offset, PATCH sends the next part)
        upload_url: `${TUS_PATH}/${upload.upload_id}`,
        expires_at: iso(upload.expires_at),
        completed_at: iso(upload.completed_at),
        created_date: iso(upload.created_date),
    };
}

export function importToResponse(row: DataImport): Record<string, unknown> {
    let errors: unknown[] = [];
    try {
        errors = row.errors ? JSON.parse(row.errors) : [];
    } catch {
        errors = [];
    }
    return {
        id: row.id,
        importer: row.importer,
        status: row.status,
        percent: row.status === "completed" ? 100 : percentOf(row.read_bytes, row.total_bytes),
        processed_rows: row.processed_rows,
        imported_rows: row.imported_rows,
        failed_rows: row.failed_rows,
        errors,
        error: row.error_message,
        // Phase 4: the name of the file and the columns the person matched (null: found by their headers)
        file_name: row.file_name ?? null,
        columns: columnChoiceOf(row.column_map),
        started_at: iso(row.started_at),
        finished_at: iso(row.finished_at),
        created_date: iso(row.created_date),
    };
}

export function extractionToResponse(row: TextExtraction, includeText: boolean): Record<string, unknown> {
    return {
        id: row.id,
        name: row.source_name,
        kind: row.kind,
        status: row.status,
        pages: row.page_count,
        characters: row.char_count,
        truncated: Boolean(row.truncated),
        error: row.error_message,
        created_date: iso(row.created_date),
        ...(includeText ? { text: row.text } : {}),
    };
}
