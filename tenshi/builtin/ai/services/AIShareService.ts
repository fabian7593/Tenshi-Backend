import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { AIViewer, ConversationStore, HISTORY_KINDS } from "@TenshiJS/ai/memory/ConversationStore";
import { AiConversation } from "@TenshiJS/ai/entities/AiConversation";
import { likePattern } from "@TenshiJS/generics/ListQuery";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";
import { eventBus } from "@TenshiJS/events/EventBus";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { systemContext } from "@TenshiJS/events/EventContext";
import { isAIPieceOn } from "@TenshiJS/ai/AIFeatures";
import { agencyPeopleAmong } from "@TenshiJS/builtin/organization/services/AgencyPrivacy";
import { ShareInput } from "@TenshiJS/builtin/ai/dtos/AIRequestDTO";
import { conversationRowToResponse, readableCitations, toolsToResponse } from "@TenshiJS/builtin/ai/dtos/AIResponseDTO";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";

/*
    3.1.11, sharing a conversation inside the organization. Its owner chooses who reads it:

        none            only me (the default)
        organization    every member of the organization it was started in
        people          the members I choose (at most SHARE_MAX_PEOPLE)

    Who receives it reads it (GET /ai/conversations/:id, "shared with me": GET /ai/conversations/shared) and may
    go on in their own copy (POST /ai/conversations/:id/copy): nobody writes in the conversation of another one
    nor spends their credits, and the original does not change. The attachments are not shared nor copied: they
    are files of the conversation of their owner. Sharing needs an organization (multi-tenant mode): in single
    mode there is nobody to share with (409). A person who leaves the organization stops reading it at once (the
    organization of the request must be the one of the conversation).

    3.2.3: who receives it never gets the text of the attachments (the excerpt of their citations is null, also in the
    copy), what it cost, nor the name of a person of the agency in a client workspace. Stopping is always possible, also
    when the plan does not include sharing any more; with AI.FEATURES.SHARE off nobody reads what was shared. The people
    chosen are told (the event ai.conversation_shared), the whole organization is not.
*/

/** The most people one conversation is shared with. */
export const SHARE_MAX_PEOPLE = 100;

/** How many people GET /ai/conversations/people answers at most. */
export const SHARE_PEOPLE_FOUND = 20;

/** Who reads a conversation besides its owner. */
export const SHARE_AUDIENCES = ["none", "organization", "people"] as const;
export type ShareAudience = typeof SHARE_AUDIENCES[number];

/** A person as the sharing shows them: the full name, else the email. */
interface PersonRow { id: string; first_name: string | null; last_name: string | null; email: string }
const nameOf = (person: PersonRow) => `${person.first_name ?? ""} ${person.last_name ?? ""}`.trim() || person.email;

/** Who shares a conversation; both null for somebody whose name is not said. */
export interface SharedOwner { id: string | null; name: string | null }

export class AIShareService {
    private conversations: ConversationStore | null = null;

    /** GET /ai/conversations/:id/share: who reads my conversation (only its owner). */
    async state(viewer: AIViewer, id: string) {
        const conversation = await this.own(viewer, id);
        return this.stateOf(conversation);
    }

    /**
     * PUT /ai/conversations/:id/share { audience, user_ids? }: who reads my conversation from now on. "people" needs
     * active members of its organization (not me); "none" stops sharing. Returns the new state and whether it changed.
     */
    async share(viewer: AIViewer, id: string, input: ShareInput, context: EventContext | null = null) {
        const conversation = await this.own(viewer, id);
        const organizationId = this.organizationOf(conversation);
        const people = input.audience === "people" ? await this.membersAmong(organizationId, input.userIds.filter(userId => userId !== viewer.userId)) : [];
        if (input.audience === "people" && people.length === 0) {
            throw AIRequestError.invalid("Choose at least one member of the organization to share with", "user_ids", "required");
        }
        const before = await this.stateOf(conversation);
        await withTransaction(async (manager) => {
            await manager.query("DELETE FROM ai_conversation_shares WHERE conversation_id = ?", [conversation.id]);
            for (const person of people) {
                await manager.query("INSERT INTO ai_conversation_shares (conversation_id, user_id) VALUES (?, ?)", [conversation.id, person]);
            }
            // The list of my conversations does not move: updated_date stays as it was
            await manager.query("UPDATE ai_conversations SET shared_with = ?, shared_date = ?, updated_date = ? WHERE id = ?",
                [input.audience, input.audience === "none" ? null : new Date(), conversation.updated_date, conversation.id]);
        });
        const after = await this.stateOf(Object.assign(new AiConversation(), conversation, { shared_with: input.audience }));
        const changed = before.audience !== after.audience || before.people.map(person => person.id).sort().join() !== after.people.map(person => person.id).sort().join();
        const known = new Set(before.people.map(person => person.id));
        const added = after.people.map(person => person.id).filter(person => !known.has(person));
        if (added.length > 0) {
            await eventBus.publish("ai.conversation_shared", {
                conversationId: conversation.id, title: conversation.title, organizationId, ownerId: viewer.userId, people: added, context: context ?? systemContext(),
            });
        }
        return { ...after, changed };
    }

    /**
     * 3.2.3, GET /ai/conversations/people: the active members of my organization whose name has [q], to choose who reads
     * a conversation. Only their names: the list of members, with the emails and the roles, needs organization.member_read.
     */
    async people(viewer: AIViewer, q: string | null) {
        const organizationId = currentOrganizationId();
        if (!isMultiTenant() || organizationId === null) return [];
        // "marco so" finds Marco Solís, also written with the last name first; who has no name, by their email
        const like = likePattern((q ?? "").trim().replace(/\s+/g, " "));
        const rows: PersonRow[] = await (await Database.getInstance()).query(
            "SELECT u.id, u.first_name, u.last_name, u.email FROM organization_members m INNER JOIN users u ON u.id = m.user_id "
            + "WHERE m.organization_id = ? AND m.status = 'active' AND m.is_deleted = 0 AND u.id <> ? AND (CONCAT_WS(' ', u.first_name, u.last_name) LIKE ? "
            + "OR CONCAT_WS(' ', u.last_name, u.first_name) LIKE ? OR (TRIM(CONCAT_WS(' ', u.first_name, u.last_name)) = '' AND u.email LIKE ?)) "
            + "ORDER BY u.first_name ASC, u.last_name ASC, u.id ASC LIMIT ?",
            [organizationId, viewer.userId, like, like, like, SHARE_PEOPLE_FOUND]);
        return rows.map(row => ({ id: String(row.id), name: nameOf(row) }));
    }

    /** GET /ai/conversations/shared: the conversations of others shared with me in this organization, the last shared first. */
    async sharedWithMe(viewer: AIViewer, page: number, size: number) {
        const organizationId = currentOrganizationId();
        if (!isMultiTenant() || organizationId === null) {
            return { data: [], pagination: { total: 0, page, size, total_pages: 0 } };
        }
        // Of this organization, not mine, and shared with all of it or with me
        const params = [organizationId, viewer.userId, viewer.userId];
        const ds = await Database.getInstance();
        const [counted] = await ds.query(
            "SELECT COUNT(*) AS total FROM ai_conversations c WHERE c.tenant_id = ? AND c.user_id <> ? AND c.is_deleted = 0 AND (c.shared_with = 'organization' "
            + "OR (c.shared_with = 'people' AND EXISTS (SELECT 1 FROM ai_conversation_shares s WHERE s.conversation_id = c.id AND s.user_id = ?)))", params);
        const rows = await ds.query(
            "SELECT c.id, c.title, c.shared_with, c.shared_date, c.created_date, c.updated_date, u.id AS owner_id, u.first_name, u.last_name, u.email "
            + "FROM ai_conversations c LEFT JOIN users u ON u.id = c.user_id WHERE c.tenant_id = ? AND c.user_id <> ? AND c.is_deleted = 0 AND "
            + "(c.shared_with = 'organization' OR (c.shared_with = 'people' AND EXISTS (SELECT 1 FROM ai_conversation_shares s WHERE s.conversation_id = c.id "
            + "AND s.user_id = ?))) ORDER BY c.shared_date DESC, c.id ASC LIMIT ? OFFSET ?",
            [...params, size, (page - 1) * size]);
        const total = Number(counted?.total ?? 0);
        const agency = await agencyPeopleAmong(organizationId, rows.map((row: any) => row.owner_id === null ? null : String(row.owner_id)));
        return {
            data: rows.map((row: any) => ({
                id: row.id, title: row.title, shared_with: row.shared_with, shared_date: row.shared_date, created_date: row.created_date, updated_date: row.updated_date,
                owner: row.owner_id === null || agency.has(String(row.owner_id)) ? { id: null, name: null } : { id: String(row.owner_id), name: nameOf(row) },
            })),
            pagination: { total, page, size, total_pages: Math.ceil(total / size) },
        };
    }

    /**
     * A conversation of another person that [viewer] may read because it is shared with them (null otherwise), with
     * its owner. GET /ai/conversations/:id reads it when it is not mine.
     */
    async sharedOf(viewer: AIViewer, id: string): Promise<{ conversation: AiConversation; owner: SharedOwner } | null> {
        const organizationId = currentOrganizationId();
        if (!isMultiTenant() || organizationId === null || typeof id !== "string" || id.trim() === "" || !isAIPieceOn("share")) return null;
        const ds = await Database.getInstance();
        const [row] = await ds.query(
            "SELECT c.id FROM ai_conversations c WHERE c.id = ? AND c.tenant_id = ? AND c.user_id <> ? AND c.is_deleted = 0 AND (c.shared_with = 'organization' OR "
            + "(c.shared_with = 'people' AND EXISTS (SELECT 1 FROM ai_conversation_shares s WHERE s.conversation_id = c.id AND s.user_id = ?)))",
            [id, organizationId, viewer.userId, viewer.userId]);
        if (!row) return null;
        const conversation = await this.store().findOwned(id, { ...viewer, isAdmin: true });
        if (conversation === null) return null;
        return { conversation, owner: await this.ownerOf(conversation) };
    }

    /** Who a conversation belongs to, for who reads the one of another person (nobody: a person of the agency, in the workspace of its client). */
    async ownerOf(conversation: AiConversation): Promise<SharedOwner> {
        const id = String(conversation.user_id);
        if ((await agencyPeopleAmong(conversation.tenant_id, [id])).size > 0) return { id: null, name: null };
        const [owner] = await (await Database.getInstance()).query("SELECT id, first_name, last_name, email FROM users WHERE id = ?", [id]);
        return { id, name: owner ? nameOf(owner) : null };
    }

    /**
     * POST /ai/conversations/:id/copy: a new conversation of mine with the messages of [id] (mine, or shared with me),
     * to go on from there. The answers keep their citations; the votes, the attachments and the runs of agents stay
     * with the original. Free: only the questions asked in the copy are charged. 3.1.18: the summary goes too, up to the
     * same message of the copy.
     */
    async copy(viewer: AIViewer, id: string) {
        const own = await this.store().findOwned(id, { ...viewer, isAdmin: false });
        const source = own ?? (await this.sharedOf(viewer, id))?.conversation ?? null;
        if (source === null) throw AIRequestError.notFound("Conversation");
        const store = this.store();
        const messages = (await store.messagesOf(source.id, 10000)).filter(message => (HISTORY_KINDS as string[]).includes(message.kind));
        const copy = await store.create(viewer.userId, source.title, source.profile);
        const titled = source.title === copy.title ? copy : await store.rename(copy, source.title);
        const ids = await store.append(copy.id, messages.map(message => ({
            role: message.role === "assistant" ? "assistant" as const : "user" as const,
            kind: message.kind === "run_partial" ? "message" as const : message.kind as "message" | "stopped",
            content: message.content,
            usage: { inputTokens: message.input_tokens, outputTokens: message.output_tokens, totalTokens: message.input_tokens + message.output_tokens },
            model: message.model,
            citations: message.citations ? readableCitations(JSON.parse(message.citations), own !== null) : null,
            provider: message.provider,
            tier: message.tier,
            prompt: message.prompt_key !== null && message.prompt_version !== null ? { key: message.prompt_key, version: message.prompt_version } : null,
            knowledge: message.knowledge ? message.knowledge.split(",") : null,
            // 3.1.23: the tools it used, without the values the other person sent; 3.1.24: and the task of a question
            tools: toolsToResponse(JSON.parse(message.tools ?? "[]")),
            unconfirmed: Boolean(Number(message.unconfirmed ?? 0)),
            task: message.task ? JSON.parse(message.task) : null,
        })));
        if (source.summary && source.summary_until_id !== null && source.summary_until_id !== undefined) {
            const last = messages.reduce((found, message, index) => Number(message.id) <= Number(source.summary_until_id) ? index : found, -1);
            if (last >= 0) await store.summarize(titled, source.summary, ids[last], 0);
        }
        return { ...conversationRowToResponse(titled), copied_from: source.id, messages: messages.length };
    }

    /** The share state of [conversation]: the audience and the people (with their names). */
    private async stateOf(conversation: AiConversation) {
        const audience = (SHARE_AUDIENCES as readonly string[]).includes(conversation.shared_with) ? conversation.shared_with as ShareAudience : "none";
        const ds = await Database.getInstance();
        const people: PersonRow[] = audience === "people"
            // 3.2.3: only the ones still active in the organization: who left reads nothing, and one more change would be refused with them
            ? await ds.query("SELECT u.id, u.first_name, u.last_name, u.email FROM ai_conversation_shares s INNER JOIN users u ON u.id = s.user_id "
                + "INNER JOIN organization_members m ON m.user_id = u.id AND m.organization_id = ? AND m.status = 'active' AND m.is_deleted = 0 "
                + "WHERE s.conversation_id = ? ORDER BY s.id", [conversation.tenant_id, conversation.id])
            : [];
        const [row] = await ds.query("SELECT shared_date FROM ai_conversations WHERE id = ?", [conversation.id]);
        return {
            conversation_id: conversation.id,
            audience,
            people: people.map(person => ({ id: String(person.id), name: nameOf(person) })),
            shared_date: audience === "none" ? null : row?.shared_date ?? null,
        };
    }

    /** The organization of my conversation, which sharing needs (409 in single mode, or for a conversation of no organization). */
    private organizationOf(conversation: AiConversation): string {
        if (!isMultiTenant() || conversation.tenant_id === null) {
            throw AIRequestError.conflict("Sharing a conversation needs an organization (multi-tenant mode): in single mode there is nobody to share with");
        }
        return conversation.tenant_id;
    }

    /** Which of [userIds] are active members of [organizationId] (400 when one is not, or when there are too many). */
    private async membersAmong(organizationId: string, userIds: string[]): Promise<string[]> {
        const unique = [...new Set(userIds)];
        if (unique.length > SHARE_MAX_PEOPLE) {
            throw AIRequestError.invalid(`A conversation is shared with at most ${SHARE_MAX_PEOPLE} people`, "user_ids", "out_of_range", { max: SHARE_MAX_PEOPLE });
        }
        if (unique.length === 0) return [];
        const ds = await Database.getInstance();
        const rows = await ds.query("SELECT user_id FROM organization_members WHERE organization_id = ? AND user_id IN (?) AND status = 'active' AND is_deleted = 0",
            [organizationId, unique]);
        const members = new Set(rows.map((row: any) => String(row.user_id)));
        const strangers = unique.filter(userId => !members.has(userId));
        if (strangers.length > 0) {
            throw AIRequestError.invalid("A conversation is shared only with active members of its organization", "user_ids", "invalid");
        }
        return unique;
    }

    /** My conversation [id] (404 otherwise; also for the super admin, who may only read others). */
    private async own(viewer: AIViewer, id: string): Promise<AiConversation> {
        const conversation = await this.store().findOwned(id, { ...viewer, isAdmin: false });
        if (conversation === null) throw AIRequestError.notFound("Conversation");
        return conversation;
    }

    private store(): ConversationStore {
        this.conversations = this.conversations ?? new ConversationStore();
        return this.conversations;
    }
}
