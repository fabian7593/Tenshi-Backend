import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";

/*
    Phase 4: what the memory across conversations keeps about a person (ai_memories and ai_memory_switches).

     - export: every memory of theirs, in each company where it was kept (the company id says which), and their own switches (the memory
       turned on or off, the chats they made private);
     - erase: their memories and their own switches are deleted; the switch of a company stays, without who changed it.
*/
export const aiMemoryPrivacyHandler: PrivacyHandler = {
    name: "ai_memory",

    async export({ userId, manager }) {
        const memories = await manager.query(
            "SELECT tenant_id AS organization_id, text, source, conversation_id, created_date, updated_date, last_used_date FROM ai_memories WHERE user_id = ? ORDER BY id",
            [userId]);
        const [person] = await manager.query("SELECT enabled, updated_date FROM ai_memory_switches WHERE scope = 'person' AND subject = ?", [userId]);
        const chats = await manager.query("SELECT subject, enabled FROM ai_memory_switches WHERE scope = 'chat' AND subject LIKE ?", [`${userId}:%`]);
        return {
            memories,
            enabled: person ? Boolean(Number(person.enabled)) : false,
            private_chats: chats.filter((row: { enabled: unknown }) => !Number(row.enabled)).map((row: { subject: string }) => row.subject.slice(userId.length + 1)),
        };
    },

    async erase({ userId, manager }) {
        await manager.query("DELETE FROM ai_memories WHERE user_id = ?", [userId]);
        await manager.query("DELETE FROM ai_memory_switches WHERE (scope = 'person' AND subject = ?) OR (scope = 'chat' AND subject LIKE ?)", [userId, `${userId}:%`]);
        await manager.query("UPDATE ai_memory_switches SET updated_by = NULL WHERE updated_by = ?", [userId]);
    },
};
