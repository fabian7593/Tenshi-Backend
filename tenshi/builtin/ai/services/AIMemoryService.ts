import { config } from "@TenshiJS/index";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { getAIClient } from "@TenshiJS/ai/AI";
import { AICreditsError } from "@TenshiJS/ai/AIErrors";
import { JsonSchema } from "@TenshiJS/ai/json/JsonSchema";
import { prompts } from "@TenshiJS/ai/prompts/PromptRegistry";
import { fenceUntrusted } from "@TenshiJS/ai/guardrails/UntrustedContent";
import { AIViewer } from "@TenshiJS/ai/memory/ConversationStore";
import { ORGANIZATION_SPACE_PREFIX } from "@TenshiJS/ai/rag/RagSpace";
import { isAIPieceOn } from "@TenshiJS/ai/AIFeatures";
import { cosineSimilarity } from "@TenshiJS/ai/rag/Retrieval";
import { activeEmbedder, isEmbeddingsActive } from "@TenshiJS/embeddings/EmbedderFactory";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { jobQueue, JobQueue } from "@TenshiJS/queue/JobQueue";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { currentOrganizationId, runWithTenant } from "@TenshiJS/tenancy/TenantContext";
import { insertLogBackend } from "@TenshiJS/utils/logsUtils";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";
import { AI_KNOWLEDGE_PERMISSION } from "@TenshiJS/builtin/ai/utils/AIPermissions";
import { CompanyRules } from "@TenshiJS/builtin/ai/utils/CompanyRules";
import { aiRulesService } from "@TenshiJS/builtin/ai/services/AIRulesService";
import { MemoryOrder } from "@TenshiJS/builtin/ai/utils/AIMemoryOrder";
import {
    AI_MEMORY_PERMISSION, MemoryRefusal, MemorySource, fitMemories, memoryBlock, memoryRefusal, sameMemory,
} from "@TenshiJS/builtin/ai/utils/AIMemoryText";

/*
    Phase 4 (spec 130, d16 to d19), the memory across conversations: short facts about a person that the chat adds to the instructions of
    each question, like the instructions of 3.1.17. Tenshi keeps them in its own table (ai_memories), so they do not depend on the model:
    Groq, Ollama, Anthropic or Gemini read the same text, and changing the model keeps the memory.

      MODE (AI.MEMORY.MODE)  off: nothing is kept nor used. explicit (default): only what the person asks ("remember that…" in the chat, or
                             "Remember this" on a message). automatic: also what the AI proposes after an answer, a small call in a job that
                             is charged in credits and shown in the chat ("Remembered: …", with Undo).
      switches               the company turns it on or off for its people (on by default); each person turns it on for themselves (off by
                             default); one chat can be private ("do not use the memory in this chat"). All three are in ai_memory_switches.
      never shared           a memory is of one person in one company: no other person, no other company, nobody with more permissions
                             reads it. A person in two companies has two separate memories. Every query filters by both.
      never kept             secrets and personal data (also e-mails and phones), passwords, identity numbers, health, and the words and
                             topics the rules of the company forbid (AIMemoryText.memoryRefusal). A memory never overrides the rules nor the
                             sources: it goes after the instructions and before the rules, and its block says so.
      limits                 MAX_ITEMS per person and company, MAX_CHARS_PER_ITEM each, MAX_CHARS_IN_PROMPT with each question: the most used
                             first, or, with the search by meaning on (module embeddings), the most related to the question.
*/

/** The job of the automatic mode: what of one answer is worth remembering. */
export const AI_MEMORY_EXTRACT_JOB = "ai.memory.extract";
const EXTRACT_PROMPT = "ai.memory.extract";
/** What the model of the automatic mode reads of the exchange (the question and the answer, each cut) */
const EXCHANGE_CHARS = 2000;
/** The most facts one answer proposes */
const MOST_PER_ANSWER = 3;

/** Whose memories: one person in one company (null: without companies, or outside every company). */
export interface MemoryOwner {
    userId: string;
    organizationId: string | null;
}

/** What the job of the automatic mode gets: ids and small facts only. */
export interface MemoryExtractPayload {
    userId: string;
    organizationId: string | null;
    conversationId: string;
    messageId: number;
    profile: string;
    tier: string | null;
}

/** The memory of one question of the chat (AIChatService). */
export interface MemoryTurn {
    owner: MemoryOwner;
    conversationId: string;
    /** The memory goes with this question and may keep what it says */
    active: boolean;
    /** The memories that went with the question */
    used: number[];
    /** What the person asked to keep now, as they wrote it (null: they did not ask) */
    asked: string | null;
    /** What was kept of it */
    saved: Array<{ id: number; text: string }>;
    /** It was already there */
    known: boolean;
    refused: MemoryRefusal | null;
    /** The block of the system prompt (null: none) */
    block: string | null;
    /** The automatic mode looks at the answer after it is stored */
    automatic: boolean;
}

/** What the answer of the chat says about the memory (null when the memory is off for everybody). */
export interface MemoryAnswer {
    active: boolean;
    used: number;
    saved: Array<{ id: number; text: string }>;
    refused: MemoryRefusal | null;
    /** What the person asked to keep when it was refused because the memory is off for them: the chat offers to turn it on and keep it */
    asked: string | null;
    /** The automatic mode is still looking at this answer: GET /ai/memory/answers/:messageId says what it kept */
    pending: boolean;
}

interface MemoryRow {
    id: number;
    text: string;
    source: MemorySource;
    conversation_id: string | null;
    message_id: number | null;
    credits: number;
    use_count: number;
    last_used_date: Date | null;
    created_date: Date;
    updated_date: Date;
}

const SCHEMA: JsonSchema = {
    type: "object",
    required: ["facts"],
    properties: { facts: { type: "array", maxItems: MOST_PER_ANSWER, items: { type: "string", maxLength: 400 } } },
};

function settings() {
    return config.AI.MEMORY;
}

/** The memory exists: its mode is not off and the chat is on. */
export function isMemoryOn(): boolean {
    return settings().MODE !== "off" && isAIPieceOn("chat");
}

/** The person and the company (`<=>` also matches NULL, the memory without a company): the memories of one company never meet the ones of another. */
const OWNER_WHERE = "user_id = ? AND tenant_id <=> ?";

function ownerFilter(owner: MemoryOwner): { params: unknown[] } {
    return { params: [owner.userId, owner.organizationId] };
}

/** The most used first, then the last used, then the newest. */
function byUse(rows: readonly MemoryRow[]): MemoryRow[] {
    return [...rows].sort((a, b) => Number(b.use_count) - Number(a.use_count)
        || new Date(b.last_used_date ?? 0).getTime() - new Date(a.last_used_date ?? 0).getTime()
        || new Date(b.updated_date).getTime() - new Date(a.updated_date).getTime());
}

function itemOf(row: MemoryRow) {
    return {
        id: Number(row.id), text: row.text, source: row.source, conversation_id: row.conversation_id ?? null,
        message_id: row.message_id === null || row.message_id === undefined ? null : Number(row.message_id),
        credits: Number(row.credits ?? 0), use_count: Number(row.use_count ?? 0),
        last_used_date: row.last_used_date ?? null, created_date: row.created_date, updated_date: row.updated_date,
    };
}

export class AIMemoryService {
    /** The answers the automatic mode looks at in this process when the module queue is off */
    private readonly running = new Set<number>();

    /** The owner of the request: the person, in the active company (multi-tenant) or in none. */
    ownerOf(viewer: AIViewer): MemoryOwner {
        return { userId: viewer.userId, organizationId: isMultiTenant() ? currentOrganizationId() : null };
    }

    /** 404 like an AI piece that is off when the mode is off (the screens show nothing). */
    assertOn(): void {
        if (!isMemoryOn()) throw AIRequestError.notFound("Memory").with({ reason: "memory_off" });
    }

    private async switchOf(scope: "company" | "person" | "chat", subject: string): Promise<boolean | null> {
        const ds = await Database.getInstance();
        const [row] = await ds.query("SELECT enabled FROM ai_memory_switches WHERE scope = ? AND subject = ? LIMIT 1", [scope, subject]);
        return row ? Boolean(Number(row.enabled)) : null;
    }

    private async setSwitch(scope: "company" | "person" | "chat", subject: string, enabled: boolean, by: string): Promise<void> {
        const ds = await Database.getInstance();
        await ds.query(
            "INSERT INTO ai_memory_switches (scope, subject, enabled, updated_by, updated_date) VALUES (?, ?, ?, ?, ?) "
            + "ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), updated_by = VALUES(updated_by), updated_date = VALUES(updated_date)",
            [scope, subject, enabled ? 1 : 0, by, new Date()]);
    }

    /** The company lets its people use the memory (on when it never said; always on without a company). */
    async companyOn(organizationId: string | null): Promise<boolean> {
        if (organizationId === null) return true;
        return (await this.switchOf("company", `${ORGANIZATION_SPACE_PREFIX}${organizationId}`)) ?? true;
    }

    /** The person turned the memory on for themselves (off until they do). */
    async personOn(userId: string): Promise<boolean> {
        return (await this.switchOf("person", userId)) ?? false;
    }

    /** One chat of the person does not use the memory. */
    async chatPrivate(userId: string, conversationId: string): Promise<boolean> {
        return (await this.switchOf("chat", `${userId}:${conversationId}`)) === false;
    }

    /** Whether the memory works for [owner] (and in [conversationId] when given). */
    async isActive(owner: MemoryOwner, conversationId: string | null = null): Promise<boolean> {
        if (!isMemoryOn()) return false;
        const [company, person, privateChat] = await Promise.all([
            this.companyOn(owner.organizationId), this.personOn(owner.userId),
            conversationId === null ? Promise.resolve(false) : this.chatPrivate(owner.userId, conversationId),
        ]);
        return company && person && !privateChat;
    }

    private async rows(owner: MemoryOwner): Promise<MemoryRow[]> {
        const ds = await Database.getInstance();
        const filter = ownerFilter(owner);
        return ds.query(
            `SELECT id, text, source, conversation_id, message_id, credits, use_count, last_used_date, created_date, updated_date FROM ai_memories WHERE ${OWNER_WHERE} ORDER BY updated_date DESC, id DESC`,
            filter.params);
    }

    /**
     * What the memory kept with each answer of my conversation [conversationId], by the id of the answer: the chat draws
     * "Remembered: …" under it also after a reload. Only mine (the memories are private); empty while the memory is off.
     */
    async keptIn(viewer: AIViewer, conversationId: string): Promise<Map<number, Array<{ id: number; text: string }>>> {
        const kept = new Map<number, Array<{ id: number; text: string }>>();
        if (!isMemoryOn()) return kept;
        const ds = await Database.getInstance();
        const rows: Array<{ id: number; text: string; message_id: number }> = await ds.query(
            `SELECT id, text, message_id FROM ai_memories WHERE ${OWNER_WHERE} AND conversation_id = ? AND message_id IS NOT NULL ORDER BY id ASC`,
            [...ownerFilter(this.ownerOf(viewer)).params, conversationId]);
        for (const row of rows) {
            const answer = Number(row.message_id);
            kept.set(answer, [...(kept.get(answer) ?? []), { id: Number(row.id), text: row.text }]);
        }
        return kept;
    }

    private async mayEditCompany(viewer: AIViewer, organizationId: string): Promise<boolean> {
        return (await getPermissionService().check(viewer.role ?? null, AI_KNOWLEDGE_PERMISSION, organizationId)).allowed;
    }

    /**
     * GET /ai/memory: what the AI remembers about me here, the switches and the limits. company: null without a company;
     * chat: the conversation of [conversationId] (private or not), else null.
     */
    async view(viewer: AIViewer, conversationId: string | null) {
        this.assertOn();
        const owner = this.ownerOf(viewer);
        const memory = settings();
        const [rows, person, company] = await Promise.all([this.rows(owner), this.personOn(owner.userId), this.companyOn(owner.organizationId)]);
        const chat = conversationId === null ? null : { conversation_id: conversationId, private: await this.chatPrivate(owner.userId, conversationId) };
        return {
            mode: memory.MODE,
            active: person && company,
            person: { enabled: person },
            company: owner.organizationId === null ? null : { enabled: company, can_edit: await this.mayEditCompany(viewer, owner.organizationId) },
            chat,
            limits: { max_items: memory.MAX_ITEMS, max_chars_per_item: memory.MAX_CHARS_PER_ITEM, max_chars_in_prompt: memory.MAX_CHARS_IN_PROMPT },
            count: rows.length,
            items: rows.map(itemOf),
        };
    }

    /** The text of a memory as it is kept: one line, checked (400 with the reason, or 409 when the list is full). */
    private async checkedText(raw: unknown, field: string): Promise<string> {
        if (typeof raw !== "string" || raw.trim() === "") throw AIRequestError.invalid(`"${field}" is required`, field, "required");
        const text = raw.replace(/\s+/g, " ").trim();
        const most = settings().MAX_CHARS_PER_ITEM;
        if (text.length > most) {
            throw AIRequestError.invalid(`"${field}" has at most ${most} characters`, field, "too_long", { max: most }).with({ reason: "too_long" });
        }
        const refused = memoryRefusal(text, await aiRulesService().effective());
        if (refused !== null) {
            throw AIRequestError.invalid(refused === "sensitive" ? "The memory never keeps sensitive data" : "The rules of the company do not allow it", field, "invalid")
                .with({ reason: refused });
        }
        return text;
    }

    /** Whether [conversationId] is a conversation of the person (or a new one nobody has yet). */
    private async ownConversationOrNew(userId: string, conversationId: string): Promise<boolean> {
        const ds = await Database.getInstance();
        const [row] = await ds.query("SELECT user_id FROM ai_conversations WHERE id = ? LIMIT 1", [conversationId]);
        return !row || String(row.user_id) === userId;
    }

    private async insert(owner: MemoryOwner, text: string, source: MemorySource, conversationId: string | null, messageId: number | null, credits: number): Promise<number> {
        const ds = await Database.getInstance();
        const now = new Date();
        const result = await ds.query(
            "INSERT INTO ai_memories (tenant_id, user_id, text, source, conversation_id, message_id, credits, use_count, created_date, updated_date) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
            [owner.organizationId, owner.userId, text, source, conversationId, messageId, credits, now, now]);
        return Number(result.insertId);
    }

    /**
     * Keeps [text] for [owner] (it was checked): the same memory again is not kept twice (it answers the one there). null when the list is
     * full.
     */
    private async keep(owner: MemoryOwner, text: string, source: MemorySource, conversationId: string | null, messageId: number | null,
                       credits: number = 0): Promise<{ id: number; text: string; known: boolean } | null> {
        const rows = await this.rows(owner);
        const same = rows.find(row => sameMemory(row.text, text));
        if (same) return { id: Number(same.id), text: same.text, known: true };
        if (rows.length >= settings().MAX_ITEMS) return null;
        return { id: await this.insert(owner, text, source, conversationId, messageId, credits), text, known: false };
    }

    /** POST /ai/memory { text, conversation_id?, message_id? }: "Remember this" on a message, or a memory written in the list. */
    async add(viewer: AIViewer, body: Record<string, unknown>) {
        this.assertOn();
        const owner = this.ownerOf(viewer);
        if (!(await this.isActive(owner))) throw AIRequestError.conflict("The memory is off: turn it on first").with({ reason: "memory_off" });
        const text = await this.checkedText(body?.text, "text");
        const conversationId = typeof body?.conversation_id === "string" && body.conversation_id.trim() !== "" ? body.conversation_id.trim().slice(0, 36) : null;
        if (conversationId !== null && !(await this.ownConversationOrNew(owner.userId, conversationId))) throw AIRequestError.notFound("Conversation");
        const messageId = Number.isInteger(Number(body?.message_id)) && Number(body?.message_id) > 0 ? Number(body.message_id) : null;
        const kept = await this.keep(owner, text, "asked", conversationId, messageId);
        if (kept === null) throw AIRequestError.conflict(`The memory is full (${settings().MAX_ITEMS}): delete one first`).with({ reason: "full" });
        return this.one(owner, kept.id);
    }

    private async one(owner: MemoryOwner, id: number) {
        const row = (await this.rows(owner)).find(item => Number(item.id) === id);
        if (!row) throw AIRequestError.notFound("Memory");
        return itemOf(row);
    }

    private idOf(raw: string): number {
        const id = Number(raw);
        if (!Number.isInteger(id) || id <= 0) throw AIRequestError.notFound("Memory");
        return id;
    }

    /** PUT /ai/memory/:id { text }: one of mine, changed by hand (its source becomes "edited"). */
    async edit(viewer: AIViewer, rawId: string, body: Record<string, unknown>) {
        this.assertOn();
        const owner = this.ownerOf(viewer);
        const id = this.idOf(rawId);
        await this.one(owner, id);
        const text = await this.checkedText(body?.text, "text");
        const ds = await Database.getInstance();
        const filter = ownerFilter(owner);
        await ds.query(`UPDATE ai_memories SET text = ?, source = 'edited', updated_date = ? WHERE id = ? AND ${OWNER_WHERE}`, [text, new Date(), id, ...filter.params]);
        return this.one(owner, id);
    }

    /** DELETE /ai/memory/:id: one of mine (also the Undo of the chat). Another person's id answers 404, like one that does not exist. */
    async remove(viewer: AIViewer, rawId: string) {
        this.assertOn();
        const owner = this.ownerOf(viewer);
        const id = this.idOf(rawId);
        const ds = await Database.getInstance();
        const filter = ownerFilter(owner);
        const result = await ds.query(`DELETE FROM ai_memories WHERE id = ? AND ${OWNER_WHERE}`, [id, ...filter.params]);
        if (Number(result?.affectedRows ?? 0) === 0) throw AIRequestError.notFound("Memory");
        return { id, deleted: true };
    }

    /** DELETE /ai/memory: everything the AI remembers about me here (the other companies keep theirs). */
    async removeAll(viewer: AIViewer) {
        this.assertOn();
        const owner = this.ownerOf(viewer);
        const ds = await Database.getInstance();
        const filter = ownerFilter(owner);
        const result = await ds.query(`DELETE FROM ai_memories WHERE ${OWNER_WHERE}`, filter.params);
        return { deleted: Number(result?.affectedRows ?? 0) };
    }

    /** PUT /ai/memory/switch { enabled }: I turn the memory on or off for myself (what is kept stays until I delete it). */
    async setPerson(viewer: AIViewer, body: Record<string, unknown>) {
        this.assertOn();
        const enabled = this.flagOf(body?.enabled, "enabled");
        await this.setSwitch("person", viewer.userId, enabled, viewer.userId);
        return { enabled };
    }

    /** GET /ai/memory/company: whether the company lets its people use the memory (needs ai.knowledge). */
    async company(viewer: AIViewer) {
        this.assertOn();
        const organizationId = this.companyOfRequest();
        return { mode: settings().MODE, enabled: await this.companyOn(organizationId), can_edit: await this.mayEditCompany(viewer, organizationId) };
    }

    /** PUT /ai/memory/company { enabled }: the company turns the memory on or off for all its people (needs ai.knowledge). */
    async setCompany(viewer: AIViewer, body: Record<string, unknown>) {
        this.assertOn();
        const organizationId = this.companyOfRequest();
        const enabled = this.flagOf(body?.enabled, "enabled");
        await this.setSwitch("company", `${ORGANIZATION_SPACE_PREFIX}${organizationId}`, enabled, viewer.userId);
        return { mode: settings().MODE, enabled, can_edit: true };
    }

    /** PUT /ai/memory/chats/:id { private }: this chat does not use the memory (also a new one, by its new_conversation_id). */
    async setChat(viewer: AIViewer, conversationId: string, body: Record<string, unknown>) {
        this.assertOn();
        const id = String(conversationId ?? "").trim().toLowerCase();
        if (!/^[0-9a-f-]{36}$/.test(id) || !(await this.ownConversationOrNew(viewer.userId, id))) throw AIRequestError.notFound("Conversation");
        const privateChat = this.flagOf(body?.private, "private");
        await this.setSwitch("chat", `${viewer.userId}:${id}`, !privateChat, viewer.userId);
        return { conversation_id: id, private: privateChat };
    }

    private companyOfRequest(): string {
        const organizationId = isMultiTenant() ? currentOrganizationId() : null;
        if (organizationId === null) throw AIRequestError.conflict("Without companies each person decides alone").with({ reason: "no_company" });
        return organizationId;
    }

    private flagOf(value: unknown, field: string): boolean {
        if (typeof value !== "boolean") throw AIRequestError.invalid(`"${field}" must be true or false`, field, value === undefined ? "required" : "invalid");
        return value;
    }

    /** Why the memory does not work for [viewer] in [conversationId] now, or null when it does (the reason that nobody here can change goes first). */
    private async whyOff(viewer: AIViewer, owner: MemoryOwner, conversationId: string): Promise<MemoryRefusal | null> {
        const [permission, company, person, privateChat] = await Promise.all([
            getPermissionService().check(viewer.role ?? null, AI_MEMORY_PERMISSION, owner.organizationId),
            this.companyOn(owner.organizationId), this.personOn(owner.userId), this.chatPrivate(owner.userId, conversationId),
        ]);
        if (!permission.allowed) return "not_allowed";
        if (!company) return "company_off";
        if (privateChat) return "private";
        return person ? null : "off";
    }

    /**
     * What a message of the chat asks to remember ([order], AIMemoryOrder; null: nothing) is kept, or the turn says why not. No model is
     * called. The turn has no block yet (forQuestion).
     */
    async keepOrder(viewer: AIViewer, conversationId: string, order: MemoryOrder | null, rules: CompanyRules): Promise<MemoryTurn> {
        const owner = this.ownerOf(viewer);
        const off = await this.whyOff(viewer, owner, conversationId);
        const turn: MemoryTurn = {
            owner, conversationId, active: off === null, used: [], asked: order?.fact ?? null, saved: [], known: false, refused: null, block: null, automatic: false,
        };
        if (order === null) return turn;
        // What cannot be kept anyway is said before "your memory is off": turning it on would not help
        const never = order.fact.length > settings().MAX_CHARS_PER_ITEM ? "too_long" as const : memoryRefusal(order.fact, rules);
        turn.refused = off !== null && off !== "off" ? off : never ?? off;
        if (turn.refused !== null) return turn;
        const kept = await this.keep(owner, order.fact, "asked", conversationId, null);
        if (kept === null) turn.refused = "full";
        else {
            turn.saved.push({ id: kept.id, text: kept.text });
            turn.known = kept.known;
        }
        return turn;
    }

    /**
     * The memory of a question of the chat: what the person asked to keep now ([order]: only of a [fresh] message, one they wrote, not a
     * task nor "Another answer"), and the block that goes with [message]. The question already passed the rules of the company. Null when
     * the memory is off for everybody.
     */
    async forQuestion(viewer: AIViewer, conversationId: string, message: string, fresh: boolean, order: MemoryOrder | null,
                      rules: CompanyRules): Promise<MemoryTurn | null> {
        if (!isMemoryOn()) return null;
        const turn = await this.keepOrder(viewer, conversationId, order, rules);
        if (!turn.active) return turn;
        const { owner } = turn;
        const chosen = await this.chosenFor(owner, viewer.userId, message);
        turn.used = chosen.map(row => Number(row.id));
        turn.block = memoryBlock(chosen.map(row => row.text));
        turn.automatic = settings().MODE === "automatic" && fresh && order === null;
        if (turn.used.length > 0) await this.markUsed(owner, turn.used);
        return turn;
    }

    /**
     * The block the memory adds to the questions of [viewer] in [conversationId] now, without a question (the room of the context, the run
     * "chat" that goes on after an approval). Nothing is marked as used. Null: none, or the memory does not work here.
     */
    async blockFor(viewer: AIViewer, conversationId: string | null): Promise<string | null> {
        if (!isMemoryOn()) return null;
        const owner = this.ownerOf(viewer);
        if (!(await this.isActive(owner, conversationId))) return null;
        return memoryBlock(fitMemories(byUse(await this.rows(owner)), settings().MAX_CHARS_IN_PROMPT).map(row => row.text));
    }

    /** The memories that go with [question]: all when they fit; else the most related (search by meaning) or the most used. */
    private async chosenFor(owner: MemoryOwner, userId: string, question: string): Promise<MemoryRow[]> {
        const rows = await this.rows(owner);
        const most = settings().MAX_CHARS_IN_PROMPT;
        const all = fitMemories(byUse(rows), most);
        if (all.length === rows.length || !isEmbeddingsActive()) return all;
        try {
            const [query, ...vectors] = await activeEmbedder().embed([question.slice(0, 2000), ...rows.map(row => row.text)], "query",
                { purpose: "chat:memory", userId });
            const related = rows.map((row, index) => ({ row, score: cosineSimilarity(query, vectors[index]) }))
                .sort((a, b) => b.score - a.score).map(item => item.row);
            return fitMemories(related, most);
        } catch {
            // The search by meaning failed: the most used go, the question is never stopped for it
            return all;
        }
    }

    private async markUsed(owner: MemoryOwner, ids: number[]): Promise<void> {
        const ds = await Database.getInstance();
        const filter = ownerFilter(owner);
        await ds.query(`UPDATE ai_memories SET use_count = use_count + 1, last_used_date = ? WHERE id IN (?) AND ${OWNER_WHERE}`,
            [new Date(), ids, ...filter.params]);
    }

    /** What the answer says before it is stored (a question without an answer of its own: nothing found, or waiting for an approval). */
    answerOf(turn: MemoryTurn | null | undefined): MemoryAnswer | null {
        if (!turn) return null;
        return {
            active: turn.active, used: turn.used.length, saved: turn.saved, refused: turn.refused,
            asked: turn.refused === "off" ? turn.asked : null, pending: false,
        };
    }

    /** What the person asked to keep points to the answer [messageId] (null: not stored), and what that answer says about the memory. */
    async linkTo(turn: MemoryTurn | null | undefined, messageId: number | null): Promise<MemoryAnswer | null> {
        const answer = this.answerOf(turn);
        if (!turn || messageId === null || turn.saved.length === 0) return answer;
        const ds = await Database.getInstance();
        const filter = ownerFilter(turn.owner);
        await ds.query(`UPDATE ai_memories SET message_id = ? WHERE id IN (?) AND message_id IS NULL AND ${OWNER_WHERE}`,
            [messageId, turn.saved.map(item => item.id), ...filter.params]);
        return answer;
    }

    /**
     * After the answer [messageId] is stored: what the person asked to keep points to it (the chat shows "Remembered: …" under it), and
     * the automatic mode looks at it (a job, or in this process without the module queue).
     */
    async afterAnswer(turn: MemoryTurn | null | undefined, messageId: number | null, call: { profile: string; tier: string | null }): Promise<MemoryAnswer | null> {
        if (!turn) return null;
        const answer = (await this.linkTo(turn, messageId))!;
        if (messageId === null) return answer;
        if (!turn.active || !turn.automatic) return answer;
        const payload: MemoryExtractPayload = {
            userId: turn.owner.userId, organizationId: turn.owner.organizationId, conversationId: turn.conversationId, messageId, profile: call.profile, tier: call.tier,
        };
        answer.pending = await this.queueExtraction(payload);
        return answer;
    }

    /** Queues the automatic mode for one answer; never fails the chat (a problem is only logged). Whether it was queued. */
    private async queueExtraction(payload: MemoryExtractPayload): Promise<boolean> {
        try {
            if (isModuleActive("queue")) {
                await jobQueue.enqueue(AI_MEMORY_EXTRACT_JOB, payload, { idempotencyKey: `${AI_MEMORY_EXTRACT_JOB}:${payload.messageId}`, queue: "ai", maxAttempts: 2 });
                return true;
            }
            this.running.add(payload.messageId);
            void this.extract(payload).catch(error => this.logFailure(payload, error)).finally(() => this.running.delete(payload.messageId));
            return true;
        } catch (error) {
            await this.logFailure(payload, error);
            return false;
        }
    }

    private async logFailure(payload: MemoryExtractPayload, error: unknown): Promise<void> {
        await insertLogBackend("extract", "AIMemoryService", `The automatic memory of the answer ${payload.messageId} failed: ${String((error as Error)?.message ?? error)}`,
            500, "WARN", payload.userId, null).catch(() => undefined);
    }

    /**
     * The job of the automatic mode: the model reads the last question and answer (and what is already remembered) and proposes at most
     * three facts; the code keeps the ones that pass the same checks as the person's. It runs as the company of the answer, so its credits
     * are charged where the chat charges. The credits go with the first fact it kept (the chat shows them).
     */
    async extract(payload: MemoryExtractPayload): Promise<number> {
        const owner: MemoryOwner = { userId: String(payload.userId), organizationId: payload.organizationId ?? null };
        return runWithTenant(owner.organizationId, async () => {
            // The person or the company may have turned it off meanwhile
            if (settings().MODE !== "automatic" || !(await this.isActive(owner, payload.conversationId))) return 0;
            const ds = await Database.getInstance();
            const [conversation] = await ds.query("SELECT user_id, tenant_id FROM ai_conversations WHERE id = ? AND is_deleted = 0", [payload.conversationId]);
            if (!conversation || String(conversation.user_id) !== owner.userId || (conversation.tenant_id ?? null) !== owner.organizationId) return 0;
            const messages: Array<{ role: string; content: string }> = await ds.query(
                "SELECT role, content FROM ai_messages WHERE conversation_id = ? AND id <= ? AND role IN ('user', 'assistant') AND kind = 'message' ORDER BY id DESC LIMIT 2",
                [payload.conversationId, payload.messageId]);
            const question = messages.find(message => message.role === "user");
            const answer = messages.find(message => message.role === "assistant");
            if (!question || !answer) return 0;
            const rules = await aiRulesService().effective();
            const existing = await this.rows(owner);
            if (existing.length >= settings().MAX_ITEMS) return 0;
            const prompt = await prompts.get(EXTRACT_PROMPT).render({}, { userId: owner.userId, role: null });
            const content = [
                `What you already remember:${existing.length > 0 ? `\n${existing.map(row => `- ${row.text}`).join("\n")}` : " nothing"}`,
                `Forbidden topics:${rules.forbiddenTopics.length > 0 ? `\n${rules.forbiddenTopics.map(topic => `- ${topic.name}`).join("\n")}` : " none"}`,
                `The person wrote:\n${fenceUntrusted(question.content.slice(0, EXCHANGE_CHARS), "question")}`,
                `The assistant answered:\n${fenceUntrusted(answer.content.slice(0, EXCHANGE_CHARS), "answer")}`,
                "Answer with the JSON only.",
            ].join("\n\n");
            let credits = 0;
            let facts: string[];
            try {
                const { value } = await getAIClient(payload.profile).structured<{ facts: string[] }>(
                    prompt.toRequest([{ role: "user", content }], { maxTokens: 200 }), SCHEMA,
                    { ...prompt.context({ purpose: "chat:memory", userId: owner.userId }), tier: payload.tier ?? null,
                      idempotencyKey: `${AI_MEMORY_EXTRACT_JOB}:${payload.messageId}`, onCredits: (charged: number) => { credits += charged; } },
                    { maxAttempts: 2, schemaName: "memory" });
                facts = Array.isArray(value?.facts) ? value.facts : [];
            } catch (error) {
                // Without credits there is nothing to keep: the answer was already given
                if (error instanceof AICreditsError) return 0;
                throw error;
            }
            let kept = 0;
            for (const raw of facts.slice(0, MOST_PER_ANSWER)) {
                const text = String(raw ?? "").replace(/\s+/g, " ").trim();
                if (text === "" || text.length > settings().MAX_CHARS_PER_ITEM || memoryRefusal(text, rules) !== null) continue;
                const rows = await this.rows(owner);
                if (rows.some(row => sameMemory(row.text, text))) continue;
                if (rows.length >= settings().MAX_ITEMS) break;
                await this.insert(owner, text, "automatic", payload.conversationId, payload.messageId, kept === 0 ? credits : 0);
                kept += 1;
            }
            return kept;
        });
    }

    /**
     * GET /ai/memory/answers/:messageId: what the memory kept from one of my answers, and whether the automatic mode still looks at it
     * (the chat asks until pending is false, to show "Remembered: …" with Undo).
     */
    async ofAnswer(viewer: AIViewer, rawId: string) {
        this.assertOn();
        const owner = this.ownerOf(viewer);
        const messageId = Number(rawId);
        if (!Number.isInteger(messageId) || messageId <= 0) throw AIRequestError.notFound("Message");
        const ds = await Database.getInstance();
        const [message] = await ds.query(
            "SELECT m.id FROM ai_messages m JOIN ai_conversations c ON c.id = m.conversation_id WHERE m.id = ? AND c.user_id = ? LIMIT 1", [messageId, owner.userId]);
        if (!message) throw AIRequestError.notFound("Message");
        const filter = ownerFilter(owner);
        const rows: MemoryRow[] = await ds.query(
            `SELECT id, text, source, conversation_id, message_id, credits, use_count, last_used_date, created_date, updated_date FROM ai_memories WHERE message_id = ? AND ${OWNER_WHERE} ORDER BY id`,
            [messageId, ...filter.params]);
        const pending = this.running.has(messageId) || (isModuleActive("queue") && await this.jobWaits(messageId));
        return {
            message_id: messageId, pending, credits: rows.reduce((sum, row) => sum + Number(row.credits ?? 0), 0),
            saved: rows.map(row => ({ id: Number(row.id), text: row.text, source: row.source })),
        };
    }

    private async jobWaits(messageId: number): Promise<boolean> {
        const ds = await Database.getInstance();
        const [job] = await ds.query("SELECT status FROM jobs WHERE idempotency_key = ? LIMIT 1", [`${AI_MEMORY_EXTRACT_JOB}:${messageId}`]);
        return job !== undefined && (job.status === "pending" || job.status === "running");
    }
}

let instance: AIMemoryService | null = null;

/** The memory across conversations (the chat, the routes and the job use the same one). */
export function aiMemoryService(): AIMemoryService {
    instance ??= new AIMemoryService();
    return instance;
}

/** The job of the automatic mode (AIModule.queueHandlers). */
export function registerMemoryExtraction(queue: Pick<JobQueue, "register">): void {
    queue.register(AI_MEMORY_EXTRACT_JOB, (payload: MemoryExtractPayload) => aiMemoryService().extract(payload).then(() => undefined), { queue: "ai", maxAttempts: 2 });
}
