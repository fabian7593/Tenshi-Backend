import { Document } from "@TenshiJS/entity/Document";
import { Upload } from "@TenshiJS/entity/Upload";
import GenericRepository from "@TenshiJS/generics/Repository/GenericRepository";
import { safeExtension } from "@TenshiJS/utils/FileUtils";

/*
    The default target of an upload: a row of the documents table (the "document" module) that points
    to the file the upload made. The bytes are already in the storage under the key of the upload; the
    document only keeps that key, so nothing is copied.
*/

const ACTION_TYPES = ["PROFILE_PICTURE", "GENERAL_GALLERY", "PERSONAL_DOCUMENT"];

/** IMG for images, DOC for what people read (PDF, Word, Excel, text, CSV), OTHER for the rest. */
export function documentTypeOf(contentType: string | null, fileName: string): "DOC" | "IMG" | "OTHER" {
    const type = String(contentType ?? "").toLowerCase();
    const extension = safeExtension(fileName);
    if (type.startsWith("image/") || ["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(extension)) return "IMG";
    if (type.startsWith("text/") || type === "application/pdf" || type.includes("word") || type.includes("excel") || type.includes("spreadsheet") ||
        ["pdf", "doc", "docx", "xls", "xlsx", "txt", "csv"].includes(extension)) return "DOC";
    return "OTHER";
}

/** Makes the document of a finished upload; returns its id. */
export async function createDocumentFromUpload(upload: Upload, metadata: Record<string, string>): Promise<number> {
    const document = new Document();
    document.title = (metadata.name || upload.file_name).slice(0, 350);
    document.code = upload.upload_id.toUpperCase();
    document.file_name = upload.storage_key;
    document.extension = safeExtension(upload.file_name);
    document.action_type = ACTION_TYPES.includes(metadata.action_type) ? metadata.action_type : "GENERAL_GALLERY";
    document.type = documentTypeOf(upload.content_type, upload.file_name);
    document.description = metadata.description ? metadata.description.slice(0, 400) : "";
    document.url = null;
    const idForTable = Number(metadata.id_for_table);
    document.id_for_table = Number.isInteger(idForTable) && idForTable >= 0 ? idForTable : 0;
    document.table = (metadata.table || "GENERAL").slice(0, 100);
    document.is_public = false;
    document.user_id = upload.user_id;
    document.created_date = new Date();
    const saved = await new GenericRepository(Document).add(document);
    return saved.id;
}
