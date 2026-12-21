import { randomUUID } from "crypto";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { ORGANIZATION_SPACE_PREFIX } from "@TenshiJS/ai/rag/RagSpace";
import { ChatSighting, newPublicKey } from "@TenshiJS/builtin/customer_chat/utils/CustomerChatOrigins";

/*
    The rows of the chat for the customers. Every query names the space (the company, or the account in single mode): the space of
    the request on the routes of the company, and the space of the public key on the public door. Nothing here crosses spaces, but
    the lookup of a public key, which is how the door finds its company.
*/

/** What a company set (customer_chat_settings), with its lists read. */
export interface ChatSettingsRow {
    id: number;
    space: string;
    tenant_id: string | null;
    enabled: boolean;
    greeting: string | null;
    color: string | null;
    sources: "all" | "chosen";
    source_ids: number[];
    origins: string[];
    hosted_page: boolean;
    public_key: string;
    monthly_limit: number | null;
    /** The websites that opened its line, and when */
    seen: ChatSighting[];
    updated_date: Date;
}

/** What may be written of the settings (the key and the space are the store's). */
export interface ChatSettingsInput {
    enabled: boolean;
    greeting: string | null;
    color: string | null;
    sources: "all" | "chosen";
    source_ids: number[];
    origins: string[];
    hosted_page: boolean;
    monthly_limit: number | null;
}

export interface ConversationRow {
    id: string;
    space: string;
    tenant_id: string | null;
    language: string;
    origin: string | null;
    messages: number;
    email: string | null;
    email_date: Date | null;
    created_date: Date;
    last_date: Date;
}

export interface MessageRow {
    id: number;
    role: "visitor" | "assistant";
    kind: string;
    content: string;
    credits: number;
    created_date: Date;
}

/** The organization of [space] ("org:<id>"), or null (single mode). */
export function organizationOfSpace(space: string): string | null {
    return space.startsWith(ORGANIZATION_SPACE_PREFIX) ? space.slice(ORGANIZATION_SPACE_PREFIX.length) : null;
}

function listOf<T>(text: unknown, keep: (value: unknown) => value is T): T[] {
    try {
        const parsed = JSON.parse(String(text ?? "[]"));
        return Array.isArray(parsed) ? parsed.filter(keep) : [];
    } catch {
        return [];
    }
}

const isText = (value: unknown): value is string => typeof value === "string";
const isSighting = (value: unknown): value is ChatSighting =>
    typeof value === "object" && value !== null && isText((value as ChatSighting).origin) && !Number.isNaN(Date.parse((value as ChatSighting).date));
const isId = (value: unknown): value is number => Number.isInteger(value) && Number(value) > 0;

function settingsOf(row: any): ChatSettingsRow {
    return {
        id: Number(row.id), space: String(row.space), tenant_id: row.tenant_id ?? null, enabled: Boolean(Number(row.enabled)),
        greeting: row.greeting ?? null, color: row.color ?? null, sources: row.sources === "chosen" ? "chosen" : "all",
        source_ids: listOf(row.source_ids, isId), origins: listOf(row.origins, isText), hosted_page: Boolean(Number(row.hosted_page)),
        public_key: String(row.public_key), monthly_limit: row.monthly_limit === null || row.monthly_limit === undefined ? null : Number(row.monthly_limit),
        seen: listOf(row.seen, isSighting), updated_date: row.updated_date,
    };
}

function conversationOf(row: any): ConversationRow {
    return {
        id: String(row.id), space: String(row.space), tenant_id: row.tenant_id ?? null, language: String(row.language), origin: row.origin ?? null,
        messages: Number(row.messages ?? 0), email: row.email ?? null, email_date: row.email_date ?? null, created_date: row.created_date, last_date: row.last_date,
    };
}

const SETTINGS_COLUMNS = "id, space, tenant_id, enabled, greeting, color, sources, source_ids, origins, hosted_page, public_key, monthly_limit, seen, updated_date";
const CONVERSATION_COLUMNS = "id, space, tenant_id, language, origin, messages, email, email_date, created_date, last_date";
/** The same columns, of the table named c (the list joins the messages) */
const LISTED_COLUMNS = CONVERSATION_COLUMNS.split(", ").map(column => `c.${column}`).join(", ");
/** The messages of a conversation of a space */
const SELECT_MESSAGES = "SELECT m.id, m.role, m.kind, m.content, m.credits, m.created_date FROM customer_chat_messages m " +
    "JOIN customer_chat_conversations c ON c.id = m.conversation_id WHERE c.space = ? AND m.conversation_id = ?";

export class CustomerChatStore {
    private async query(sql: string, values: unknown[] = []): Promise<any> {
        return (await Database.getInstance()).query(sql, values);
    }

    async settings(space: string): Promise<ChatSettingsRow | null> {
        const [row] = await this.query(`SELECT ${SETTINGS_COLUMNS} FROM customer_chat_settings WHERE space = ?`, [space]);
        return row ? settingsOf(row) : null;
    }

    /** The settings of a public key (the only lookup across companies: it is how the public door finds its company). */
    async settingsByKey(key: string): Promise<ChatSettingsRow | null> {
        const [row] = await this.query(`SELECT ${SETTINGS_COLUMNS} FROM customer_chat_settings WHERE public_key = ?`, [key]);
        return row ? settingsOf(row) : null;
    }

    /** Writes the settings of [space] (the first time with a new public key). [owner]: the account in single mode. */
    async save(space: string, input: ChatSettingsInput, changedBy: string, owner: string | null): Promise<ChatSettingsRow> {
        const values = [input.enabled ? 1 : 0, input.greeting, input.color, input.sources, JSON.stringify(input.source_ids), JSON.stringify(input.origins),
            input.hosted_page ? 1 : 0, input.monthly_limit, changedBy];
        const existing = await this.settings(space);
        if (existing === null) {
            await this.query("INSERT INTO customer_chat_settings (enabled, greeting, color, sources, source_ids, origins, hosted_page, monthly_limit, changed_by, " +
                "space, tenant_id, user_id, public_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [...values, space, organizationOfSpace(space), owner ?? changedBy, newPublicKey()]);
        } else {
            await this.query("UPDATE customer_chat_settings SET enabled = ?, greeting = ?, color = ?, sources = ?, source_ids = ?, origins = ?, hosted_page = ?, " +
                "monthly_limit = ?, changed_by = ?, updated_date = CURRENT_TIMESTAMP WHERE space = ?", [...values, space]);
        }
        return (await this.settings(space))!;
    }

    /** Keeps where the line of [space] was opened (its settings did not change: updated_date stays). */
    async keepSightings(space: string, seen: ChatSighting[]): Promise<void> {
        await this.query("UPDATE customer_chat_settings SET seen = ? WHERE space = ?", [JSON.stringify(seen), space]);
    }

    /** A new public key for [space]: the line pasted with the old one stops working (the new one was not seen anywhere yet). */
    async rotateKey(space: string, changedBy: string): Promise<ChatSettingsRow | null> {
        await this.query("UPDATE customer_chat_settings SET public_key = ?, seen = NULL, changed_by = ?, updated_date = CURRENT_TIMESTAMP WHERE space = ?",
            [newPublicKey(), changedBy, space]);
        return this.settings(space);
    }

    /** The conversations of [space] that count for the month since [since]. */
    async countSince(space: string, since: Date): Promise<number> {
        const [row] = await this.query("SELECT COUNT(*) AS total FROM customer_chat_conversations WHERE space = ? AND created_date >= ? AND counted = 1", [space, since]);
        return Number(row?.total ?? 0);
    }

    async createConversation(space: string, visitorHash: string, language: string, origin: string | null, counted: boolean): Promise<ConversationRow> {
        const id = randomUUID();
        await this.query("INSERT INTO customer_chat_conversations (id, tenant_id, space, visitor_hash, language, origin, counted) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [id, organizationOfSpace(space), space, visitorHash, language, origin === null ? null : origin.slice(0, 200), counted ? 1 : 0]);
        return (await this.conversation(space, id))!;
    }

    async conversation(space: string, id: string): Promise<ConversationRow | null> {
        const [row] = await this.query(`SELECT ${CONVERSATION_COLUMNS} FROM customer_chat_conversations WHERE space = ? AND id = ?`, [space, id]);
        return row ? conversationOf(row) : null;
    }

    /** The conversation of the token of a visitor in [space] (its hash), or null. */
    async conversationOfVisitor(space: string, visitorHash: string): Promise<ConversationRow | null> {
        const [row] = await this.query(`SELECT ${CONVERSATION_COLUMNS} FROM customer_chat_conversations WHERE space = ? AND visitor_hash = ? ORDER BY created_date DESC LIMIT 1`,
            [space, visitorHash]);
        return row ? conversationOf(row) : null;
    }

    async addMessage(conversation: ConversationRow, role: "visitor" | "assistant", kind: string, content: string, credits: number = 0): Promise<void> {
        await this.query("INSERT INTO customer_chat_messages (conversation_id, tenant_id, role, kind, content, credits) VALUES (?, ?, ?, ?, ?, ?)",
            [conversation.id, conversation.tenant_id, role, kind, content, Math.max(0, Math.round(credits))]);
        // A question of the visitor counts one more message; an answer only moves the date
        await this.query("UPDATE customer_chat_conversations SET last_date = CURRENT_TIMESTAMP, messages = messages + ? WHERE space = ? AND id = ?",
            [role === "visitor" ? 1 : 0, conversation.space, conversation.id]);
    }

    /** The messages of a conversation (of [space]), the first first; [last]: only the last ones. */
    async messages(space: string, conversationId: string, last: number | null = null): Promise<MessageRow[]> {
        const rows: any[] = last === null
            ? await this.query(`${SELECT_MESSAGES} ORDER BY m.id ASC`, [space, conversationId])
            : await this.query(`${SELECT_MESSAGES} ORDER BY m.id DESC LIMIT ?`, [space, conversationId, Math.max(1, Math.floor(last))]);
        const messages = rows.map(row => ({ id: Number(row.id), role: row.role === "visitor" ? "visitor" as const : "assistant" as const, kind: String(row.kind),
            content: String(row.content), credits: Number(row.credits ?? 0), created_date: row.created_date }));
        return last === null ? messages : messages.reverse();
    }

    async leaveEmail(conversation: ConversationRow, email: string): Promise<void> {
        await this.query("UPDATE customer_chat_conversations SET email = ?, email_date = CURRENT_TIMESTAMP, last_date = CURRENT_TIMESTAMP WHERE space = ? AND id = ?",
            [email, conversation.space, conversation.id]);
    }

    /** One page of the conversations of [space], the last first, with the first question and the credits they cost. */
    async list(space: string, page: number, size: number): Promise<{ rows: Array<ConversationRow & { preview: string | null; credits: number }>; total: number }> {
        const [count] = await this.query("SELECT COUNT(*) AS total FROM customer_chat_conversations WHERE space = ?", [space]);
        const rows: any[] = await this.query(
            `SELECT ${LISTED_COLUMNS}, ` +
            "(SELECT m.content FROM customer_chat_messages m WHERE m.conversation_id = c.id AND m.role = 'visitor' ORDER BY m.id ASC LIMIT 1) AS preview, " +
            "(SELECT COALESCE(SUM(m.credits), 0) FROM customer_chat_messages m WHERE m.conversation_id = c.id) AS credits " +
            "FROM customer_chat_conversations c WHERE c.space = ? ORDER BY c.last_date DESC, c.id DESC LIMIT ? OFFSET ?",
            [space, size, (page - 1) * size]);
        return {
            rows: rows.map(row => ({ ...conversationOf(row), preview: row.preview === null || row.preview === undefined ? null : String(row.preview), credits: Number(row.credits ?? 0) })),
            total: Number(count?.total ?? 0),
        };
    }

    /** Deletes a conversation of [space] with its messages; false when [space] has no such conversation. */
    async remove(space: string, id: string): Promise<boolean> {
        const conversation = await this.conversation(space, id);
        if (conversation === null) return false;
        await this.query("DELETE FROM customer_chat_messages WHERE conversation_id = ?", [conversation.id]);
        await this.query("DELETE FROM customer_chat_conversations WHERE space = ? AND id = ?", [space, conversation.id]);
        return true;
    }

    /** Deletes the conversations whose last message is older than [days] (CUSTOMER_CHAT.KEEP_DAYS); how many. */
    async purgeOlderThan(days: number): Promise<number> {
        const before = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
        let total = 0;
        // In small batches: a big table is never locked for long
        for (;;) {
            const rows: Array<{ id: string }> = await this.query("SELECT id FROM customer_chat_conversations WHERE last_date < ? LIMIT 500", [before]);
            if (rows.length === 0) return total;
            const ids = rows.map(row => row.id);
            await this.query("DELETE FROM customer_chat_messages WHERE conversation_id IN (?)", [ids]);
            await this.query("DELETE FROM customer_chat_conversations WHERE id IN (?)", [ids]);
            total += ids.length;
        }
    }

    /** Everything of [space] (the account of single mode that is erased). */
    async eraseSpace(space: string): Promise<void> {
        await this.query("DELETE FROM customer_chat_messages WHERE conversation_id IN (SELECT id FROM customer_chat_conversations WHERE space = ?)", [space]);
        await this.query("DELETE FROM customer_chat_conversations WHERE space = ?", [space]);
        await this.query("DELETE FROM customer_chat_settings WHERE space = ?", [space]);
    }
}

let instance: CustomerChatStore | null = null;

export function customerChatStore(): CustomerChatStore {
    instance ??= new CustomerChatStore();
    return instance;
}
