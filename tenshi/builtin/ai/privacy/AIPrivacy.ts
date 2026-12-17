import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";
import { removeOwnerVectors } from "@TenshiJS/ai/search/ConversationIndex";

/*
    What the AI layer keeps about a user: chats (ai_conversations + ai_messages), what they said of the answers
    (ai_feedback, 3.1.10), runs of agents (ai_runs + ai_run_steps) and the usage accounting (ai_usage). The
    documents of the RAG are the module rag (its own privacy handler).

     - export: the chats with their messages (and the kind of each one: an answer the person stopped says
       "stopped") and who they are shared with (3.1.11), their votes (useful or not, reason, comment), the runs
       and the totals of the usage. A conversation the user deleted (3.1.7) is gone: it is not exported; the
       conversations of others shared with them are of their owners. Their own instructions of the chat (3.1.17); the
       ones of a company are of the company, even when they wrote them. Their own tasks (3.1.24) too;
     - erase: chats (and their vectors, 3.1.13), votes, sharing (theirs, and with them), runs and their own instructions
       are deleted; the instructions of a company they wrote stay, without who wrote them. The usage rows are kept for
       the accounting of the costs but without the user (user_id NULL): they hold only numbers, never prompts.
*/
export const aiPrivacyHandler: PrivacyHandler = {
    name: "ai",

    async export({ userId, manager }) {
        const conversations = await manager.query(
            "SELECT id, title, profile, shared_with, created_date, updated_date FROM ai_conversations WHERE user_id = ? AND is_deleted = 0 ORDER BY created_date", [userId]);
        for (const conversation of conversations) {
            conversation.messages = await manager.query(
                "SELECT role, kind, content, created_date FROM ai_messages WHERE conversation_id = ? ORDER BY id", [conversation.id]);
        }
        const feedback = (await manager.query(
            "SELECT conversation_id, message_id, useful, reason, comment, created_date, updated_date FROM ai_feedback WHERE user_id = ? ORDER BY id", [userId]))
            .map((row: Record<string, unknown>) => ({ ...row, useful: Boolean(Number(row.useful)) }));
        const runs = await manager.query(
            "SELECT id, name, status, output_preview, created_date, finished_date FROM ai_runs WHERE user_id = ? ORDER BY created_date", [userId]);
        const [usage] = await manager.query(
            "SELECT COUNT(*) AS calls, COALESCE(SUM(total_tokens), 0) AS total_tokens, COALESCE(SUM(cost_usd), 0) AS cost_usd FROM ai_usage WHERE user_id = ?", [userId]);
        const [instructions] = await manager.query(
            "SELECT text, created_date, updated_date FROM ai_instructions WHERE scope = 'person' AND subject = ?", [userId]);
        // 3.1.24: the tasks they wrote for themselves
        const tasks = await manager.query(
            "SELECT title, description, text, created_date, updated_date FROM ai_tasks WHERE scope = 'person' AND user_id = ? ORDER BY id", [userId]);
        // 3.1.21: the questions of theirs the rules stopped (the rule and the date: the text was never kept)
        const stopped = await manager.query(
            "SELECT rule, detail, stage, created_date FROM ai_stopped_questions WHERE user_id = ? ORDER BY id", [userId]);
        return {
            conversations,
            feedback,
            runs,
            instructions: instructions ?? null,
            tasks,
            stopped_questions: stopped,
            usage: { calls: Number(usage?.calls ?? 0), total_tokens: Number(usage?.total_tokens ?? 0), cost_usd: Number(usage?.cost_usd ?? 0) },
        };
    },

    async erase({ userId, manager }) {
        await manager.query("DELETE FROM ai_feedback WHERE user_id = ? OR conversation_id IN (SELECT id FROM ai_conversations WHERE user_id = ?)", [userId, userId]);
        await manager.query("DELETE FROM ai_conversation_shares WHERE user_id = ? OR conversation_id IN (SELECT id FROM ai_conversations WHERE user_id = ?)", [userId, userId]);
        // 3.1.13: the vectors of their conversations (the search by meaning)
        await removeOwnerVectors((sql, params) => manager.query(sql, params), userId);
        await manager.query("DELETE FROM ai_messages WHERE conversation_id IN (SELECT id FROM ai_conversations WHERE user_id = ?)", [userId]);
        await manager.query("DELETE FROM ai_conversations WHERE user_id = ?", [userId]);
        await manager.query("DELETE FROM ai_run_steps WHERE run_id IN (SELECT id FROM ai_runs WHERE user_id = ?)", [userId]);
        await manager.query("DELETE FROM ai_runs WHERE user_id = ?", [userId]);
        await manager.query("UPDATE ai_usage SET user_id = NULL WHERE user_id = ?", [userId]);
        // 3.1.17: their own instructions go; those of a company stay, without who wrote them
        await manager.query("DELETE FROM ai_instructions WHERE scope = 'person' AND subject = ?", [userId]);
        await manager.query("UPDATE ai_instructions SET updated_by = NULL WHERE updated_by = ?", [userId]);
        // 3.1.24: and their own tasks; those of a company stay
        await manager.query("DELETE FROM ai_tasks WHERE scope = 'person' AND user_id = ?", [userId]);
        await manager.query("UPDATE ai_tasks SET updated_by = NULL WHERE updated_by = ?", [userId]);
        // 3.1.19 and 3.1.21: the policy and the rules of a company stay, without who changed them; the questions stopped stay
        // for the counts of the owner, without the person
        await manager.query("UPDATE ai_knowledge_policies SET updated_by = NULL WHERE updated_by = ?", [userId]);
        await manager.query("UPDATE ai_rules SET updated_by = NULL WHERE updated_by = ?", [userId]);
        await manager.query("UPDATE ai_stopped_questions SET user_id = NULL WHERE user_id = ?", [userId]);
    },
};
