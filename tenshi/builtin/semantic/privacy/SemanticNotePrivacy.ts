import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";

/*
    The notes of the semantic search sample (table semantic_notes, only with the module semantic).
     - export: title, content and date (not the embedding: numbers derived from the content);
     - erase: deleted.
*/
export const semanticNotePrivacyHandler: PrivacyHandler = {
    name: "semantic_notes",

    async export({ userId, manager }) {
        return manager.query("SELECT id, title, content, created_date FROM semantic_notes WHERE user_id = ? ORDER BY id", [userId]);
    },

    async erase({ userId, manager }) {
        await manager.query("DELETE FROM semantic_notes WHERE user_id = ?", [userId]);
    },
};
