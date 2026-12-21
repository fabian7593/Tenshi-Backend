import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";

/*
    Spec 130 (5.10): in single mode the chat for the customers is the account's own (its space is the id of the account): it goes with
    the export and with the account. In a company the chat and its conversations belong to the company: an account that goes only
    loses its name in "who changed it".
*/
export const customerChatPrivacyHandler: PrivacyHandler = {
    name: "customer_chat",

    async export({ userId, manager }) {
        const [settings] = await manager.query(
            "SELECT enabled, greeting, color, sources, origins, hosted_page, monthly_limit, created_date, updated_date FROM customer_chat_settings WHERE space = ?", [userId]);
        const conversations = await manager.query(
            "SELECT id, language, origin, messages, email, created_date, last_date FROM customer_chat_conversations WHERE space = ? ORDER BY created_date", [userId]);
        return settings ? { settings: { ...settings, origins: JSON.parse(String(settings.origins ?? "[]")) }, conversations } : { settings: null, conversations: [] };
    },

    async erase({ userId, manager }) {
        await manager.query("DELETE FROM customer_chat_messages WHERE conversation_id IN (SELECT id FROM customer_chat_conversations WHERE space = ?)", [userId]);
        await manager.query("DELETE FROM customer_chat_conversations WHERE space = ?", [userId]);
        await manager.query("DELETE FROM customer_chat_settings WHERE space = ?", [userId]);
        await manager.query("UPDATE customer_chat_settings SET changed_by = NULL WHERE changed_by = ?", [userId]);
        await manager.query("UPDATE customer_chat_settings SET user_id = NULL WHERE user_id = ?", [userId]);
    },
};
