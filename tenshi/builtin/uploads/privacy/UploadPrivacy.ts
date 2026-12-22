import { Upload } from "@TenshiJS/entity/Upload";
import { DataImport } from "@TenshiJS/entity/DataImport";
import { TextExtraction } from "@TenshiJS/entity/TextExtraction";
import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";
import { deleteTusFile } from "@TenshiJS/uploads/TusServer";
import { insertLogBackend } from "@TenshiJS/utils/logsUtils";
import { importToResponse, uploadToResponse } from "@TenshiJS/builtin/uploads/dtos/UploadDTO";

/*
    What the module uploads keeps about a user (tables uploads, data_imports and text_extractions):

     - export: the uploads (name, size, state), the imports with their reports and the extractions
       (without their text); the files of the finished uploads are documents, exported by the module document;
     - erase: the rows are deleted in the transaction; after the commit the files go too, the finished ones
       (whatever they became: a document, a source of the AI, an import) and the pieces of the ones never
       finished. A file already gone (its document erased it) is not an error.
*/

/** tus answers a file that is not there with a 404 (ERRORS.FILE_NOT_FOUND). */
const alreadyGone = (error: any): boolean => Number(error?.status_code) === 404 || error?.code === "ENOENT";
export const uploadPrivacyHandler: PrivacyHandler = {
    name: "uploads",

    async export({ userId, manager }) {
        const [uploads, imports, extractions] = await Promise.all([
            manager.getRepository(Upload).find({ where: { user_id: userId }, order: { id: "ASC" } }),
            manager.getRepository(DataImport).find({ where: { user_id: userId }, order: { id: "ASC" } }),
            manager.getRepository(TextExtraction).find({ where: { user_id: userId }, order: { id: "ASC" } }),
        ]);
        return {
            uploads: uploads.map(uploadToResponse),
            imports: imports.map(importToResponse),
            extractions: extractions.map(row => ({ id: row.id, name: row.source_name, kind: row.kind, status: row.status, characters: row.char_count, created_date: row.created_date })),
        };
    },

    async erase({ userId, manager, afterCommit }) {
        const files = await manager.getRepository(Upload).find({ where: { user_id: userId } });
        await manager.getRepository(Upload).delete({ user_id: userId });
        await manager.getRepository(DataImport).delete({ user_id: userId });
        await manager.getRepository(TextExtraction).delete({ user_id: userId });
        afterCommit(async () => {
            for (const upload of files) {
                try {
                    await deleteTusFile(upload.storage_key);
                } catch (error: any) {
                    if (alreadyGone(error)) continue;
                    await insertLogBackend("erase", "UploadPrivacy",
                        `The file of an upload of a deleted account could not be deleted (key ${upload.storage_key}): ${String(error?.message ?? error)}. Delete it by hand.`,
                        500, "ERROR", null, null);
                }
            }
        });
    },
};
