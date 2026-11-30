import { Document } from "@TenshiJS/entity/Document";
import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";
import { getFileStorage } from "@TenshiJS/services/FileStorage/FileStorageFactory";
import { insertLogBackend } from "@TenshiJS/utils/logsUtils";
import { config } from "@TenshiJS/index";

/*
    The documents of a user (table documents and their files in FILE_STORAGE).

     - export: the data of each document and the route to download its file (the files themselves
       are not copied into the JSON: they can be large);
     - erase: the rows are deleted in the transaction; the files are deleted after the commit (a
       storage cannot be rolled back). A file that cannot be deleted is written to the log so an
       administrator can remove it.
*/
export const documentPrivacyHandler: PrivacyHandler = {
    name: "documents",

    async export({ userId, manager }) {
        const backend = String(config.COMPANY.BACKEND_HOST ?? "").replace(/\/+$/, "");
        const documents = await manager.getRepository(Document).find({ where: { user_id: userId }, order: { id: "ASC" } });
        return documents.map(document => ({
            id: document.id, title: document.title, type: document.type, extension: document.extension,
            description: document.description, table: document.table, id_for_table: document.id_for_table,
            is_public: Boolean(document.is_public), is_deleted: Boolean(document.is_deleted), created_date: document.created_date,
            download: `${backend}/document/file?id=${document.id}`,
        }));
    },

    async erase({ userId, manager, afterCommit }) {
        const documents = await manager.getRepository(Document).find({ where: { user_id: userId } });
        await manager.getRepository(Document).delete({ user_id: userId });
        const keys = documents.map(document => document.file_name).filter(Boolean);
        afterCommit(async () => {
            const storage = getFileStorage();
            for (const key of keys) {
                try {
                    await storage.delete(key);
                } catch (error: any) {
                    await insertLogBackend("erase", "DocumentPrivacy",
                        `The file of a deleted account could not be deleted (key ${key}): ${String(error?.message ?? error)}. Delete it by hand.`,
                        500, "ERROR", null, null);
                }
            }
        });
    },
};
