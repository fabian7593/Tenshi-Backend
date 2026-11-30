import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";

/*
    The rows of a user in ai_chunks, the table of the first RAG of the 2.0 development builds (module
    vector). Nothing writes them any more, but a database may still have some: they are exported and
    erased with the account like any other data of the user.
*/
export const vectorPrivacyHandler: PrivacyHandler = {
    name: "vector",

    async export({ userId, manager }) {
        const chunks = await manager.query(
            "SELECT collection, source, chunk_index, content, created_date FROM ai_chunks WHERE user_id = ? ORDER BY id", [userId]);
        return { legacy_rag_chunks: chunks };
    },

    async erase({ userId, manager }) {
        await manager.query("DELETE FROM ai_chunks WHERE user_id = ?", [userId]);
    },
};
