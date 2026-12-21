import { TenancyMove } from "@TenshiJS/modules/defineModule";
import { ORGANIZATION_SPACE_PREFIX } from "@TenshiJS/ai/rag/RagSpace";

/*
    Phase 4: the chat for the customers when the data moves between single and multi-tenant mode (tenancy:to-multi,
    tenancy:to-single). Its space is the space of the sources it reads: the account in single mode, "org:<id>" in
    multi. The move fills tenant_id and moves the sources of the RAG; this moves each chat and its conversations with
    them, so the chat keeps reading its files. To multi: the chat goes to the organization of its row. To single: to
    the account that set it up. A chat whose new space already has one stays where it is (nothing is deleted).
*/

type SettingsRow = { id: number; space: string; tenant_id: string | null; user_id: string | null };

/** Moves the space of every chat to the one of the new mode; returns how many chats moved. */
export async function moveCustomerChatSpaces(move: TenancyMove): Promise<number> {
    const [table] = await move.query(
        "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'customer_chat_settings'");
    if (Number(table?.n ?? 0) === 0) return 0;
    const rows: SettingsRow[] = await move.query("SELECT id, space, tenant_id, user_id FROM customer_chat_settings ORDER BY id ASC");
    const taken = new Set(rows.map(row => row.space));
    let moved = 0;
    for (const row of rows) {
        const target = move.to === "multi"
            ? (row.tenant_id !== null ? `${ORGANIZATION_SPACE_PREFIX}${row.tenant_id}` : null)
            : (row.space.startsWith(ORGANIZATION_SPACE_PREFIX) ? row.user_id : null);
        if (target === null || target === row.space || taken.has(target)) continue;
        // The conversations first: they are found by the space the chat has now
        await move.query("UPDATE customer_chat_conversations SET space = ? WHERE space = ?", [target, row.space]);
        await move.query("UPDATE customer_chat_settings SET space = ? WHERE id = ?", [target, row.id]);
        taken.delete(row.space);
        taken.add(target);
        moved++;
    }
    return moved;
}
