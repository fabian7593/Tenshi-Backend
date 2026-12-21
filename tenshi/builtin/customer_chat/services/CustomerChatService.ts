import { config } from "@TenshiJS/index";
import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { CHAT_COLLECTION } from "@TenshiJS/builtin/ai/utils/CompanyFiles";
import { RequestViewer } from "@TenshiJS/generics/Controller/ActionController";
import {
    ChatSettingsInput, ChatSettingsRow, ConversationRow, customerChatStore,
} from "@TenshiJS/builtin/customer_chat/services/CustomerChatStore";
import { planOfSpace, spaceOfRequest, usageOfSpace } from "@TenshiJS/builtin/customer_chat/services/CustomerChatAccess";
import { CustomerChatError } from "@TenshiJS/builtin/customer_chat/utils/CustomerChatErrors";
import { HOSTED_ORIGIN, normalizeOrigins, recentSightings } from "@TenshiJS/builtin/customer_chat/utils/CustomerChatOrigins";
import { CUSTOMER_CHAT_MANAGE_PERMISSION } from "@TenshiJS/builtin/customer_chat/utils/CustomerChatPermissions";

/*
    The routes of the company (spec 130, 5.10): turn the chat for its customers on, say what it may read and where it may open, read
    its conversations and delete them. In a company it needs ai.customer_chat (the owner and the admins of the company); in single
    mode each account has its own chat.
*/

const MAX_GREETING = 300;
const MAX_SOURCE_IDS = 200;
const MAX_MONTHLY = 1_000_000;
const MAX_PAGE_SIZE = 50;

/** The settings when the company never saved them: off, every source, its own page on. */
const DEFAULTS: ChatSettingsInput = { enabled: false, greeting: null, color: null, sources: "all", source_ids: [], origins: [], hosted_page: true, monthly_limit: null };

function settingsView(row: ChatSettingsRow | null) {
    const settings = row ?? { ...DEFAULTS, public_key: null, updated_date: null };
    return {
        enabled: settings.enabled, greeting: settings.greeting, color: settings.color, sources: settings.sources, source_ids: settings.source_ids,
        origins: settings.origins, hosted_page: settings.hosted_page, monthly_limit: settings.monthly_limit, public_key: settings.public_key,
        updated_date: settings.updated_date,
    };
}

function conversationSummary(row: ConversationRow & { preview?: string | null; credits?: number }) {
    return {
        id: row.id, created_date: row.created_date, last_date: row.last_date, language: row.language,
        // Where it was opened: one of the websites of the company, or its own page
        place: row.origin === HOSTED_ORIGIN ? "page" : "website", website: row.origin === HOSTED_ORIGIN ? null : row.origin,
        messages: row.messages, email_left: row.email !== null, preview: row.preview ?? null, credits: row.credits ?? 0,
    };
}

/** [body] read as the settings of the chat (a field that is not valid answers 400 with its name). */
export function readSettingsInput(body: any): ChatSettingsInput {
    const input = body ?? {};
    const flag = (name: string, fallback: boolean): boolean => {
        const value = input[name];
        if (value === undefined) return fallback;
        if (typeof value !== "boolean") throw CustomerChatError.invalid(`"${name}" must be true or false`, name);
        return value;
    };
    const text = (name: string, max: number): string | null => {
        const value = input[name];
        if (value === undefined || value === null) return null;
        if (typeof value !== "string") throw CustomerChatError.invalid(`"${name}" must be a text`, name);
        const trimmed = value.trim();
        if (trimmed.length > max) throw CustomerChatError.invalid(`"${name}" has more than ${max} characters`, name, "too_long", { max });
        return trimmed === "" ? null : trimmed;
    };
    const color = text("color", 7);
    if (color !== null && !/^#[0-9a-fA-F]{6}$/.test(color)) throw CustomerChatError.invalid('"color" is a color like #0f766e', "color", "format");
    const sources = input.sources === undefined ? "all" : input.sources;
    if (sources !== "all" && sources !== "chosen") throw CustomerChatError.invalid('"sources" is "all" or "chosen"', "sources");
    const ids = input.source_ids === undefined || input.source_ids === null ? [] : input.source_ids;
    if (!Array.isArray(ids) || ids.length > MAX_SOURCE_IDS || ids.some((id: unknown) => !Number.isInteger(id) || Number(id) <= 0)) {
        throw CustomerChatError.invalid(`"source_ids" is a list of at most ${MAX_SOURCE_IDS} ids of documents`, "source_ids");
    }
    const listed = input.origins === undefined || input.origins === null ? [] : input.origins;
    if (!Array.isArray(listed)) throw CustomerChatError.invalid('"origins" is a list of websites', "origins");
    const { origins, invalid } = normalizeOrigins(listed);
    if (invalid !== null) throw CustomerChatError.invalid(`"${invalid}" is not a website (https://www.example.com)`, "origins", "format", { value: invalid });
    if (origins.length > config.CUSTOMER_CHAT.MAX_ORIGINS) {
        throw CustomerChatError.invalid(`At most ${config.CUSTOMER_CHAT.MAX_ORIGINS} websites`, "origins", "out_of_range", { max: config.CUSTOMER_CHAT.MAX_ORIGINS });
    }
    const monthly = input.monthly_limit;
    if (monthly !== undefined && monthly !== null && (!Number.isInteger(monthly) || monthly < 1 || monthly > MAX_MONTHLY)) {
        throw CustomerChatError.invalid(`"monthly_limit" is a whole number from 1 to ${MAX_MONTHLY}, or null`, "monthly_limit");
    }
    return {
        enabled: flag("enabled", false), greeting: text("greeting", MAX_GREETING), color: color === null ? null : color.toLowerCase(), sources,
        source_ids: [...new Set(ids.map(Number))] as number[], origins, hosted_page: flag("hosted_page", true), monthly_limit: monthly ?? null,
    };
}

export class CustomerChatService {
    /** In a company: whether [viewer] has ai.customer_chat (403 otherwise). In single mode the account is the owner of its chat. */
    private async spaceOf(viewer: RequestViewer): Promise<string> {
        const space = spaceOfRequest(viewer.userId);
        if (isMultiTenant() && !(await getPermissionService().check(viewer.role, CUSTOMER_CHAT_MANAGE_PERMISSION, currentOrganizationId())).allowed) {
            throw CustomerChatError.forbidden(`The chat for the customers needs the permission ${CUSTOMER_CHAT_MANAGE_PERMISSION}`).with({ reason: "forbidden" });
        }
        return space;
    }

    /** The documents of the sources of [space] the chat may read (the files of the company, the chat collection). */
    private async filesOf(space: string): Promise<Array<{ id: number; name: string; ready: boolean }>> {
        const rows: Array<{ id: number; source: string; title: string | null; status: string }> = await (await Database.getInstance()).query(
            "SELECT id, source, title, status FROM rag_documents WHERE space = ? AND collection = ? AND is_deleted = 0 ORDER BY id DESC LIMIT 500",
            [space, CHAT_COLLECTION]);
        return rows.map(row => ({ id: Number(row.id), name: String(row.title || row.source), ready: row.status === "indexed" }));
    }

    /** GET /customer-chat: the settings, whether the plan includes it, the use of the month and the files it may read. */
    async view(viewer: RequestViewer) {
        const space = await this.spaceOf(viewer);
        const [row, plan] = await Promise.all([customerChatStore().settings(space), planOfSpace(space)]);
        return {
            state: !plan.included ? "not_in_plan" : row?.enabled ? "on" : "off",
            settings: settingsView(row),
            usage: await usageOfSpace(space, plan, row?.monthly_limit ?? null),
            files: await this.filesOf(space),
            // Where its line was opened: on a website of the list (it works there) or on another one (it does not show there)
            seen: recentSightings(row?.seen ?? []).map(one => ({ website: one.origin, allowed: row!.origins.includes(one.origin), last_date: one.date })),
            limits: { max_message_chars: config.CUSTOMER_CHAT.MAX_MESSAGE_CHARS, max_origins: config.CUSTOMER_CHAT.MAX_ORIGINS, keep_days: config.CUSTOMER_CHAT.KEEP_DAYS },
        };
    }

    /**
     * PUT /customer-chat: the whole settings again. Turning it on needs a plan that includes it (402 not_in_plan). [read] gives the input once
     * the person may change it: who may not gets 403 for any body, never a 400 that tells what the fields are.
     */
    async update(viewer: RequestViewer, read: () => ChatSettingsInput) {
        const space = await this.spaceOf(viewer);
        const input = read();
        const plan = await planOfSpace(space);
        if (input.enabled && !plan.included) {
            throw new CustomerChatError(ConstStatusJson.PAYMENT_REQUIRED, "The plan of the company does not include the chat for the customers").with({ reason: "not_in_plan" });
        }
        if (input.source_ids.length > 0) {
            // Only documents of this company: an id of another one is refused, never read
            const files = new Set((await this.filesOf(space)).map(file => file.id));
            const foreign = input.source_ids.find(id => !files.has(id));
            if (foreign !== undefined) throw CustomerChatError.invalid(`The document ${foreign} is not one of the sources of the company`, "source_ids", "not_found");
        }
        const previous = await customerChatStore().settings(space);
        await customerChatStore().save(space, input, viewer.userId, isMultiTenant() ? null : space);
        return { view: await this.view(viewer), changed: changedFields(previous, input) };
    }

    /** POST /customer-chat/key: a new public key (the old line stops working). 409 before the first save. */
    async rotateKey(viewer: RequestViewer) {
        const space = await this.spaceOf(viewer);
        if ((await customerChatStore().rotateKey(space, viewer.userId)) === null) {
            throw CustomerChatError.conflict("Save the chat for the customers once before changing its key").with({ reason: "not_set_up" });
        }
        return this.view(viewer);
    }

    /** GET /customer-chat/conversations?page&size: the last first. */
    async conversations(viewer: RequestViewer, page: number, size: number) {
        const space = await this.spaceOf(viewer);
        const safePage = Number.isInteger(page) && page > 0 ? page : 1;
        const safeSize = Number.isInteger(size) && size > 0 ? Math.min(size, MAX_PAGE_SIZE) : 20;
        const { rows, total } = await customerChatStore().list(space, safePage, safeSize);
        return { conversations: rows.map(conversationSummary), total, page: safePage, size: safeSize };
    }

    /** GET /customer-chat/conversations/:id: with its messages and the email the visitor left (404 when it is not of this company). */
    async conversation(viewer: RequestViewer, id: string) {
        const space = await this.spaceOf(viewer);
        const row = await customerChatStore().conversation(space, id);
        if (row === null) throw CustomerChatError.notFound("Conversation").with({ reason: "not_found" });
        const messages = await customerChatStore().messages(space, row.id);
        return {
            ...conversationSummary({ ...row, credits: messages.reduce((sum, message) => sum + message.credits, 0) }),
            email: row.email, email_date: row.email_date,
            messages: messages.map(message => ({ role: message.role, kind: message.kind, content: message.content, created_date: message.created_date })),
        };
    }

    /** DELETE /customer-chat/conversations/:id (404 when it is not of this company). */
    async remove(viewer: RequestViewer, id: string): Promise<void> {
        const space = await this.spaceOf(viewer);
        if (!(await customerChatStore().remove(space, id))) throw CustomerChatError.notFound("Conversation").with({ reason: "not_found" });
    }
}

/** The names of what changed (for the audit: never the values a company wrote). */
function changedFields(previous: ChatSettingsRow | null, input: ChatSettingsInput): string[] {
    const before = previous ?? { ...DEFAULTS };
    return (Object.keys(input) as Array<keyof ChatSettingsInput>)
        .filter(name => JSON.stringify(before[name]) !== JSON.stringify(input[name]));
}

let instance: CustomerChatService | null = null;

export function customerChatService(): CustomerChatService {
    instance ??= new CustomerChatService();
    return instance;
}
