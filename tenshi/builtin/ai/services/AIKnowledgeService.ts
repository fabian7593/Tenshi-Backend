import { config } from "@TenshiJS/index";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { AIKnowledgeKind, AIKnowledgeMode, AI_KNOWLEDGE_KINDS, AI_KNOWLEDGE_MODES } from "@TenshiJS/config/ConfigManager";
import { AIViewer } from "@TenshiJS/ai/memory/ConversationStore";
import { ORGANIZATION_SPACE_PREFIX } from "@TenshiJS/ai/rag/RagSpace";
import { isAIPieceOn, pieceState } from "@TenshiJS/ai/AIFeatures";
import { aiTierService } from "@TenshiJS/ai/AITiers";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";
import { declareCreditAction, priceOfAction } from "@TenshiJS/credits/CreditActions";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";
import { AI_KNOWLEDGE_PERMISSION } from "@TenshiJS/builtin/ai/utils/AIPermissions";

/*
    3.1.19, what the AI may use (d25). Three kinds of knowledge that combine:

        sources   the files of the space and the ones attached (module rag), cited [n]
        general   what the model knows; with the sources on, what they do not cover (the answer says so)
        web       the results of a search of the web, cited with their link (AI.WEB.PROVIDER, piece "web", credits)

    Three levels decide, as Microsoft does with Copilot (the admin policy, and the toggle of the person while the
    admin allows it):

        the platform   which kinds exist: the sources with the module rag, the web with a search provider and, when
                       AI.PLAN_FEATURES lists "web", in the plan of the owner
        the space      each kind off, on, or the choice of each person with its default (who has ai.knowledge, admin
                       and owner by default). A space that never chose follows AI.KNOWLEDGE.DEFAULTS; in single mode
                       there is no space and those defaults are the policy
        the person     the kinds left to choose (the chat sends sources, general and web; a missing one takes its default)

    A value sent against a lock is refused (403 knowledge_locked): the answer never uses something else in silence.
    Nothing left to answer with is a 400. Each search of the web is the credit action "ai.web_search".
*/

/** What one answer uses. */
export type Knowledge = Record<AIKnowledgeKind, boolean>;
/** What the person asked for: a kind not sent is null (its default). */
export type KnowledgeRequest = Record<AIKnowledgeKind, boolean | null>;

export interface KnowledgeRule {
    mode: AIKnowledgeMode;
    default: boolean;
}
export type KnowledgePolicy = Record<AIKnowledgeKind, KnowledgeRule>;

/** Why a kind cannot be used here: no module rag, no search provider (or the piece is off), or not in the plan. */
export type KnowledgeUnavailable = "no_rag" | "no_provider" | "not_in_plan";

/** 3.1.19: the credit action of a search of the web (the platform edits its price; 0 or inactive is free). */
export const AI_WEB_SEARCH_ACTION = declareCreditAction({
    code: "ai.web_search", credits: 1, name: "Web search", description: "The AI searches the web to answer a question",
    translations: {
        es: { name: "Búsqueda en la web", description: "La IA busca en la web para responder una pregunta" },
        "pt-BR": { name: "Pesquisa na web", description: "A IA pesquisa na web para responder a uma pergunta" },
        ja: { name: "ウェブ検索", description: "AIが質問に答えるためにウェブを検索します" },
        "zh-CN": { name: "网络搜索", description: "AI 搜索网络来回答问题" },
    },
});

interface PolicyRow {
    sources_mode: string;
    sources_default: number | boolean;
    general_mode: string;
    general_default: number | boolean;
    web_mode: string;
    web_default: number | boolean;
    updated_by: string | null;
    updated_date: Date;
}

/** The policy of AI.KNOWLEDGE.DEFAULTS. */
function defaultPolicy(): KnowledgePolicy {
    const defaults = config.AI.KNOWLEDGE.DEFAULTS;
    return {
        sources: { mode: defaults.SOURCES.MODE, default: defaults.SOURCES.DEFAULT },
        general: { mode: defaults.GENERAL.MODE, default: defaults.GENERAL.DEFAULT },
        web: { mode: defaults.WEB.MODE, default: defaults.WEB.DEFAULT },
    };
}

function modeOf(value: string, fallback: AIKnowledgeMode): AIKnowledgeMode {
    return (AI_KNOWLEDGE_MODES as readonly string[]).includes(value) ? value as AIKnowledgeMode : fallback;
}

/** The policy of a stored row (a mode it does not know keeps the default one). */
function policyOf(row: PolicyRow): KnowledgePolicy {
    const defaults = defaultPolicy();
    const rule = (kind: AIKnowledgeKind): KnowledgeRule => ({
        mode: modeOf(row[`${kind}_mode`], defaults[kind].mode),
        default: Boolean(Number(row[`${kind}_default`])),
    });
    return { sources: rule("sources"), general: rule("general"), web: rule("web") };
}

/** Whether a kind with [rule] is used when the person sends [asked] (null: not sent). */
function valueOf(rule: KnowledgeRule, asked: boolean | null): boolean {
    if (rule.mode === "off") return false;
    if (rule.mode === "on") return true;
    return asked ?? rule.default;
}

/** Reads PUT /ai/knowledge { sources, general, web }: each one { mode, default? }. */
export function readKnowledgePolicy(body: any): KnowledgePolicy {
    const policy = {} as KnowledgePolicy;
    for (const kind of AI_KNOWLEDGE_KINDS) {
        const rule = body?.[kind];
        if (rule === null || typeof rule !== "object" || Array.isArray(rule)) {
            throw AIRequestError.invalid(`"${kind}" is required: { mode, default? }`, kind, "required");
        }
        if (!(AI_KNOWLEDGE_MODES as readonly unknown[]).includes(rule.mode)) {
            throw AIRequestError.invalid(`"${kind}.mode" must be one of ${AI_KNOWLEDGE_MODES.join(", ")}`, `${kind}.mode`, "invalid");
        }
        if (rule.default !== undefined && typeof rule.default !== "boolean") {
            throw AIRequestError.invalid(`"${kind}.default" must be true or false`, `${kind}.default`, "invalid");
        }
        // The default matters only while each person chooses: "on" is on and "off" is off
        policy[kind] = { mode: rule.mode, default: rule.mode === "choice" ? rule.default === true : rule.mode === "on" };
    }
    return policy;
}

export class AIKnowledgeService {
    /** The space of the request: "org:<id>" of the active organization, or null (single mode, or no organization). */
    private spaceOfRequest(): string | null {
        const organizationId = isMultiTenant() ? currentOrganizationId() : null;
        return organizationId === null ? null : `${ORGANIZATION_SPACE_PREFIX}${organizationId}`;
    }

    private async row(space: string): Promise<PolicyRow | null> {
        const ds = await Database.getInstance();
        const rows: PolicyRow[] = await ds.query(
            "SELECT sources_mode, sources_default, general_mode, general_default, web_mode, web_default, updated_by, updated_date "
            + "FROM ai_knowledge_policies WHERE space = ? LIMIT 1", [space]);
        return rows[0] ?? null;
    }

    /** The policy of the space of the request (its own, or AI.KNOWLEDGE.DEFAULTS), and the row when it chose one. */
    async policy(): Promise<{ policy: KnowledgePolicy; row: PolicyRow | null }> {
        const space = this.spaceOfRequest();
        const row = space === null ? null : await this.row(space);
        return { policy: row === null ? defaultPolicy() : policyOf(row), row };
    }

    /** Why each kind cannot be used by the owner of [userId] here (null: it can). */
    async unavailable(userId: string | null): Promise<Record<AIKnowledgeKind, KnowledgeUnavailable | null>> {
        let web: KnowledgeUnavailable | null = null;
        if (!isAIPieceOn("web")) web = "no_provider";
        else if (pieceState("web", await aiTierService().accessOfUser(userId)) === "not_in_plan") web = "not_in_plan";
        return { sources: isModuleActive("rag") ? null : "no_rag", general: null, web };
    }

    /** What a search of the web costs in credits (0 while the module credits is off, or the action is free). */
    async webCredits(): Promise<number> {
        if (!isModuleActive("credits")) return 0;
        const price = await priceOfAction(AI_WEB_SEARCH_ACTION.code);
        return price !== null && price.active ? price.credits : 0;
    }

    private async mayEdit(viewer: AIViewer): Promise<boolean> {
        if (this.spaceOfRequest() === null) return false;
        return (await getPermissionService().check(viewer.role, AI_KNOWLEDGE_PERMISSION, currentOrganizationId())).allowed;
    }

    /** The name of who changed it last (the full name, else the email), or null. */
    private async authorOf(userId: string | null): Promise<{ id: string; name: string } | null> {
        if (userId === null) return null;
        const ds = await Database.getInstance();
        const [person] = await ds.query("SELECT id, first_name, last_name, email FROM users WHERE id = ?", [userId]);
        if (!person) return null;
        return { id: String(person.id), name: `${person.first_name ?? ""} ${person.last_name ?? ""}`.trim() || person.email };
    }

    /**
     * GET /ai/knowledge: the policy here and what each kind is for me. For each kind: mode and default (the policy),
     * available and why not, locked (I may not change it) and value (what the chat uses when I send nothing).
     */
    async view(viewer: AIViewer) {
        const [{ policy, row }, unavailable, webCredits, canEdit] = await Promise.all([
            this.policy(), this.unavailable(viewer.userId), this.webCredits(), this.mayEdit(viewer)]);
        const kinds = Object.fromEntries(AI_KNOWLEDGE_KINDS.map(kind => {
            const reason = unavailable[kind];
            const rule = policy[kind];
            return [kind, {
                mode: rule.mode,
                default: rule.default,
                available: reason === null,
                unavailable_reason: reason,
                locked: reason !== null || rule.mode !== "choice",
                value: reason === null && valueOf(rule, null),
            }];
        }));
        return {
            ...kinds,
            // "company": the space chose its own policy or may choose one; "platform": the defaults of the platform (single mode)
            scope: this.spaceOfRequest() === null ? "platform" : "company",
            custom: row !== null,
            can_edit: canEdit,
            web_credits: webCredits,
            updated_by: await this.authorOf(row?.updated_by ?? null),
            updated_date: row?.updated_date ?? null,
        };
    }

    /**
     * PUT /ai/knowledge: writes the policy of the space (who has ai.knowledge; 409 in single mode). It must leave something
     * to answer with, and the web only while it is available. Returns the new view and whether it changed (to audit it).
     */
    async update(viewer: AIViewer, policy: KnowledgePolicy) {
        const space = this.spaceOfRequest();
        if (space === null) throw AIRequestError.conflict("Without companies the platform decides what the AI may use (AI.KNOWLEDGE.DEFAULTS)");
        if (!(await this.mayEdit(viewer))) {
            throw AIRequestError.forbidden(`Deciding what the AI may use needs the permission ${AI_KNOWLEDGE_PERMISSION}`);
        }
        const unavailable = await this.unavailable(viewer.userId);
        for (const kind of AI_KNOWLEDGE_KINDS) {
            if (unavailable[kind] !== null && policy[kind].mode !== "off") {
                throw AIRequestError.invalid(`"${kind}" is not available here (${unavailable[kind]}): its mode must be off`, `${kind}.mode`, "invalid")
                    .with({ reason: "knowledge_unavailable", kind, unavailable_reason: unavailable[kind] });
            }
        }
        if (AI_KNOWLEDGE_KINDS.every(kind => policy[kind].mode === "off")) {
            throw AIRequestError.invalid("At least one kind must stay on or be the choice of each person", "sources.mode", "invalid")
                .with({ reason: "nothing_to_use" });
        }
        const before = await this.row(space);
        const ds = await Database.getInstance();
        await ds.query(
            "INSERT INTO ai_knowledge_policies (space, sources_mode, sources_default, general_mode, general_default, web_mode, web_default, updated_by) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE sources_mode = VALUES(sources_mode), sources_default = VALUES(sources_default), "
            + "general_mode = VALUES(general_mode), general_default = VALUES(general_default), web_mode = VALUES(web_mode), "
            + "web_default = VALUES(web_default), updated_by = VALUES(updated_by), updated_date = CURRENT_TIMESTAMP",
            [space, policy.sources.mode, policy.sources.default ? 1 : 0, policy.general.mode, policy.general.default ? 1 : 0,
             policy.web.mode, policy.web.default ? 1 : 0, viewer.userId]);
        const old = before === null ? defaultPolicy() : policyOf(before);
        const changed = AI_KNOWLEDGE_KINDS.some(kind => old[kind].mode !== policy[kind].mode || old[kind].default !== policy[kind].default);
        return { ...(await this.view(viewer)), changed };
    }

    /**
     * What a question of [viewer] uses when it asks for [asked]: a kind not available or off is not used, one that is on
     * is used, one left to choose takes what was sent (or its default). A value against a lock is refused (403), and
     * nothing left is a 400.
     */
    async resolve(viewer: AIViewer, asked: KnowledgeRequest): Promise<Knowledge> {
        const [{ policy }, unavailable] = await Promise.all([this.policy(), this.unavailable(viewer.userId)]);
        const knowledge = {} as Knowledge;
        for (const kind of AI_KNOWLEDGE_KINDS) {
            const rule = policy[kind];
            const value = unavailable[kind] === null && valueOf(rule, asked[kind]);
            if (asked[kind] !== null && asked[kind] !== value) {
                const why = unavailable[kind] ?? (rule.mode === "off" ? "off" : "on");
                throw AIRequestError.forbidden(`"${kind}" is set by the company (${why}): it cannot be ${asked[kind] ? "on" : "off"}`)
                    .with({ reason: "knowledge_locked", kind });
            }
            knowledge[kind] = value;
        }
        if (!AI_KNOWLEDGE_KINDS.some(kind => knowledge[kind])) {
            throw AIRequestError.invalid("The question uses nothing to answer with: turn on the sources, the general knowledge or the web", "general", "invalid")
                .with({ reason: "nothing_to_use" });
        }
        return knowledge;
    }
}

let instance: AIKnowledgeService | null = null;

export function aiKnowledgeService(): AIKnowledgeService {
    instance ??= new AIKnowledgeService();
    return instance;
}
