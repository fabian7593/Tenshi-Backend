import { config } from "@TenshiJS/index";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { getAIClient } from "@TenshiJS/ai/AI";
import { estimateTextTokens } from "@TenshiJS/ai/AIClient";
import { AIError } from "@TenshiJS/ai/AIErrors";
import { JsonSchema } from "@TenshiJS/ai/json/JsonSchema";
import { prompts } from "@TenshiJS/ai/prompts/PromptRegistry";
import { fenceUntrusted } from "@TenshiJS/ai/guardrails/UntrustedContent";
import { AIViewer } from "@TenshiJS/ai/memory/ConversationStore";
import { ORGANIZATION_SPACE_PREFIX } from "@TenshiJS/ai/rag/RagSpace";
import type { AITier } from "@TenshiJS/ai/AITiers";
import { AI_RULES_HARMFUL, AIRulesHarmful } from "@TenshiJS/config/ConfigManager";
import { translate } from "@TenshiJS/i18n/Texts";
import { Language } from "@TenshiJS/i18n/Languages";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { agencyEnabled, ownedByAgency, parentOf } from "@TenshiJS/tenancy/AgencyAccess";
import { kindOf } from "@TenshiJS/builtin/organization/utils/OrganizationKinds";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";
import { insertLogBackend } from "@TenshiJS/utils/logsUtils";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";
import { outsideTopic } from "@TenshiJS/builtin/ai/utils/OutsideTopics";
import { AI_RULES_PERMISSION } from "@TenshiJS/builtin/ai/utils/AIPermissions";
import {
    CompanyRules, defaultRules, findStop, floorOf, ForbiddenTopic, mergeRules, needsTopicCheck, RULE_LIMITS, rulesBlock, Stop, STOP_RULES, StopRule,
} from "@TenshiJS/builtin/ai/utils/CompanyRules";

/*
    3.1.21, the rules of a company (see tenshi/builtin/ai/utils/CompanyRules.ts for the layers). One row of ai_rules per space that
    wrote its own (a company, an agency or a client workspace); the others follow AI.RULES.DEFAULTS, the only rules in single mode.
    Who edits them: who has ai.rules (admin and owner by default). An agency may share its rules with the client workspaces it still
    owns: they follow both, the stricter of each. The lists of AI.RULES.DEFAULTS apply in every company (the floor).

    A question or an answer the rules stop is recorded in ai_stopped_questions with the rule, the person and the date, never its
    text: GET /ai/rules/stopped lets the owner tune the rules.
*/

/** The space of the stopped questions in single mode (there is no company). */
export const PLATFORM_SPACE = "platform";

/** The prompt of the check before the model (tenshi/ai/prompts/seeds/ai.rules.check.md). */
export const RULES_CHECK_PROMPT = "ai.rules.check";

/**
 * 3.1.25: what the check says a request is. It sorts and the code decides: a small model sorts well ("company", "work", "outside")
 * and judges badly ("allowed", "forbidden").
 */
const KINDS = ["company", "app", "work", "business_fact", "greeting", "harmful", "outside"] as const;

/** The topic of a request that is about none of the forbidden ones. */
const NO_TOPIC = "none";

/**
 * The answer of the check. "about" goes first: a few words of what the request is about give a small model a step before the kind
 * (3.1.22). It is never stored nor logged: the questions stopped keep only the rule. "harmful" is there only when it is checked.
 * 3.1.26: the forbidden topics are chosen by their name, and only when there are some: asked for a number, a small model made one up.
 */
function sortedSchema(harmfulToo: boolean, topics: readonly string[]): JsonSchema {
    return {
        type: "object",
        required: ["about", "kind", ...(topics.length > 0 ? ["topic"] : [])],
        properties: {
            about: { type: "string", maxLength: 80 },
            kind: { type: "string", enum: KINDS.filter(kind => kind !== "harmful" || harmfulToo) },
            ...(topics.length > 0 ? { topic: { type: "string", enum: [NO_TOPIC, ...topics] } } : {}),
        },
    };
}

interface Sorted {
    about?: string;
    kind: typeof KINDS[number];
    topic?: string;
}

/** What the check before the model says: the rule the question broke (null: none), its credits, and whether its topic was checked. */
export interface Checked {
    stop: Stop | null;
    credits: number;
    checked: boolean;
}

/** The errors of a check that cannot answer: the question goes on with the rules of the prompt (it is never stopped by mistake). */
const CHECK_FAILURES = new Set(["unavailable", "timeout", "rate_limited", "server_error", "invalid_response", "structured_output",
    "bad_request", "not_supported", "unauthorized", "config"]);

interface RulesRow {
    business: string;
    only_work: number | boolean;
    competitors: string | null;
    speak_well: number | boolean;
    forbidden_topics: string | null;
    blocked_words: string | null;
    no_promises: number | boolean;
    harmful: string;
    message: string;
    shared_with_clients: number | boolean;
    updated_by: string | null;
    updated_date: Date;
}

/** What PUT /ai/rules writes (read by readRulesInput). */
export interface RulesInput {
    rules: CompanyRules;
    /** Only an agency: whether its client workspaces follow these rules too (null: as it was) */
    sharedWithClients: boolean | null;
}

/** What the chat needs to check a question: the profile of the chat, its level and the language of the person. */
export interface RulesCall {
    profile: string;
    tier: AITier;
    language: Language;
    /** 3.1.22: what is checked: a question of the chat (the default) or the task given to an agent of the app. */
    subject?: "question" | "agent_task";
}

/** A list of JSON of the table (an invalid one is empty). */
function listOf<T>(text: string | null): T[] {
    if (!text) return [];
    try {
        const parsed = JSON.parse(text);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function rulesOf(row: RulesRow): CompanyRules {
    return {
        business: row.business ?? "",
        onlyWork: Boolean(row.only_work),
        competitors: listOf<string>(row.competitors).map(String),
        speakWell: Boolean(row.speak_well),
        forbiddenTopics: listOf<ForbiddenTopic>(row.forbidden_topics)
            .map(topic => ({ name: String(topic?.name ?? ""), example: String(topic?.example ?? "") })).filter(topic => topic.name !== ""),
        blockedWords: listOf<string>(row.blocked_words).map(String),
        noPromises: Boolean(row.no_promises),
        harmful: (AI_RULES_HARMFUL as readonly string[]).includes(row.harmful) ? row.harmful as AIRulesHarmful : "standard",
        message: row.message ?? "",
    };
}

/** The rules as the routes answer them. */
export function rulesToResponse(rules: CompanyRules) {
    return {
        business: rules.business,
        only_work: rules.onlyWork,
        competitors: rules.competitors,
        speak_well: rules.speakWell,
        forbidden_topics: rules.forbiddenTopics.map(topic => ({ name: topic.name, example: topic.example })),
        blocked_words: rules.blockedWords,
        no_promises: rules.noPromises,
        harmful: rules.harmful,
        message: rules.message,
    };
}

function sameRules(a: CompanyRules, b: CompanyRules): boolean {
    return JSON.stringify(rulesToResponse(a)) === JSON.stringify(rulesToResponse(b));
}

export class AIRulesService {
    /** The space of the request: "org:<id>" of the active organization, or null (single mode, or no organization). */
    private spaceOfRequest(): string | null {
        const organizationId = isMultiTenant() ? currentOrganizationId() : null;
        return organizationId === null ? null : `${ORGANIZATION_SPACE_PREFIX}${organizationId}`;
    }

    private async row(space: string): Promise<RulesRow | null> {
        const ds = await Database.getInstance();
        const rows: RulesRow[] = await ds.query(
            "SELECT business, only_work, competitors, speak_well, forbidden_topics, blocked_words, no_promises, harmful, message, shared_with_clients, "
            + "updated_by, updated_date FROM ai_rules WHERE space = ? LIMIT 1", [space]);
        return rows[0] ?? null;
    }

    /** The agency whose shared rules the active organization follows (a client workspace it still owns), else null. */
    private async sharingAgency(): Promise<string | null> {
        const organizationId = isMultiTenant() ? currentOrganizationId() : null;
        if (organizationId === null || !agencyEnabled() || !(await ownedByAgency(organizationId))) return null;
        return parentOf(organizationId);
    }

    /** Whether the company of the request is an agency (it may share its rules with its client workspaces). */
    private async isAgency(): Promise<boolean> {
        const organizationId = isMultiTenant() ? currentOrganizationId() : null;
        return organizationId !== null && agencyEnabled() && (await kindOf(null, organizationId)).kind === "agency";
    }

    /** Whether [viewer] manages the rules here (the permission ai.rules). */
    private async mayManage(viewer: AIViewer): Promise<boolean> {
        return (await getPermissionService().check(viewer.role, AI_RULES_PERMISSION, currentOrganizationId())).allowed;
    }

    /** The name of who changed them last (the full name, else the email), or null. */
    private async authorOf(userId: string | null): Promise<{ id: string; name: string } | null> {
        if (userId === null) return null;
        const ds = await Database.getInstance();
        const [person] = await ds.query("SELECT id, first_name, last_name, email FROM users WHERE id = ?", [userId]);
        if (!person) return null;
        return { id: String(person.id), name: `${person.first_name ?? ""} ${person.last_name ?? ""}`.trim() || person.email };
    }

    /** The rules the agency shares with the active client workspace, else null. */
    private async sharedRules(): Promise<CompanyRules | null> {
        const agencyId = await this.sharingAgency();
        if (agencyId === null) return null;
        const row = await this.row(`${ORGANIZATION_SPACE_PREFIX}${agencyId}`);
        return row !== null && row.shared_with_clients ? rulesOf(row) : null;
    }

    /** The rules a question of the request follows: the ones of the space (or the defaults), the shared ones and the floor. */
    async effective(): Promise<CompanyRules> {
        const settings = config.AI.RULES;
        const space = this.spaceOfRequest();
        if (space === null) return defaultRules(settings, true);
        const [row, shared] = await Promise.all([this.row(space), this.sharedRules()]);
        return mergeRules(row === null ? defaultRules(settings, false) : rulesOf(row), shared, floorOf(settings));
    }

    /** The name of the active company, or null (single mode). */
    private async companyName(): Promise<string | null> {
        const organizationId = isMultiTenant() ? currentOrganizationId() : null;
        if (organizationId === null) return null;
        const ds = await Database.getInstance();
        const [row] = await ds.query("SELECT name FROM organizations WHERE id = ? LIMIT 1", [organizationId]);
        return row?.name ? String(row.name) : null;
    }

    /** The message of Tenshi for out of bounds in [language], with the name of the company when there is one. */
    async defaultMessage(language: Language): Promise<string> {
        const company = await this.companyName();
        return company === null ? translate(language, "ai", "rules.outOfBoundsGeneric") : translate(language, "ai", "rules.outOfBounds", { company });
    }

    /** What a person reads when [rules] stop a question or an answer: the message of the company, else the one of Tenshi. */
    async messageOf(rules: CompanyRules, language: Language): Promise<string> {
        return rules.message !== "" ? rules.message : this.defaultMessage(language);
    }

    /** The block of rules of the system prompt for [rules] in [language], [checked] when the check let the request go (see rulesBlock). */
    async systemBlock(rules: CompanyRules, language: Language, checked = false): Promise<string> {
        return rulesBlock(rules, await this.messageOf(rules, language), checked);
    }

    /**
     * GET /ai/rules: the rules here. rules: the ones of the space (or the defaults); agency: the ones an agency shares with this
     * client workspace (read only), else null; platform: the lists of the platform that always apply. scope company, or platform
     * in single mode (AI.RULES.DEFAULTS, read only). tokens: about what the block adds to each question.
     */
    async view(viewer: AIViewer, language: Language) {
        const settings = config.AI.RULES;
        const space = this.spaceOfRequest();
        const [row, shared, canManage, isAgency] = await Promise.all([
            space === null ? null : this.row(space), this.sharedRules(), this.mayManage(viewer), this.isAgency()]);
        const own = space === null ? defaultRules(settings, true) : row === null ? defaultRules(settings, false) : rulesOf(row);
        const effective = space === null ? own : mergeRules(own, shared, floorOf(settings));
        const floor = floorOf(settings);
        return {
            scope: space === null ? "platform" : "company",
            custom: row !== null,
            can_edit: space !== null && canManage,
            can_see_stopped: canManage,
            rules: rulesToResponse(own),
            agency: shared === null ? null : rulesToResponse(shared),
            platform: space === null ? null : { forbidden_topics: floor.forbiddenTopics, blocked_words: floor.blockedWords },
            shared_with_clients: isAgency ? Boolean(row?.shared_with_clients) : null,
            default_message: await this.defaultMessage(language),
            check: { enabled: settings.CHECK.ENABLED },
            tokens: estimateTextTokens(await this.systemBlock(effective, language)),
            limits: {
                business_chars: RULE_LIMITS.BUSINESS_CHARS, message_chars: RULE_LIMITS.MESSAGE_CHARS,
                competitors: RULE_LIMITS.COMPETITORS, competitor_chars: RULE_LIMITS.COMPETITOR_CHARS,
                topics: RULE_LIMITS.TOPICS, topic_name_chars: RULE_LIMITS.TOPIC_NAME_CHARS, topic_example_chars: RULE_LIMITS.TOPIC_EXAMPLE_CHARS,
                words: RULE_LIMITS.WORDS, word_chars: RULE_LIMITS.WORD_CHARS,
            },
            updated_by: await this.authorOf(row?.updated_by ?? null),
            updated_date: row?.updated_date ?? null,
        };
    }

    /**
     * PUT /ai/rules: writes the rules of the space (who has ai.rules; 409 in single mode). shared_with_clients only for an agency.
     * Returns the new view and whether they changed (to audit it).
     */
    async update(viewer: AIViewer, input: RulesInput, language: Language) {
        const space = this.spaceOfRequest();
        if (space === null) throw AIRequestError.conflict("Without companies the platform sets the rules of the AI (AI.RULES.DEFAULTS)");
        if (!(await this.mayManage(viewer))) {
            throw AIRequestError.forbidden(`Changing the rules of the AI needs the permission ${AI_RULES_PERMISSION}`);
        }
        if (input.sharedWithClients !== null && !(await this.isAgency())) {
            throw AIRequestError.invalid("Only an agency shares its rules with its client workspaces", "shared_with_clients", "invalid");
        }
        const before = await this.row(space);
        const shared = input.sharedWithClients ?? Boolean(before?.shared_with_clients);
        const rules = input.rules;
        const ds = await Database.getInstance();
        await ds.query(
            "INSERT INTO ai_rules (space, business, only_work, competitors, speak_well, forbidden_topics, blocked_words, no_promises, harmful, message, "
            + "shared_with_clients, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE business = VALUES(business), "
            + "only_work = VALUES(only_work), competitors = VALUES(competitors), speak_well = VALUES(speak_well), forbidden_topics = VALUES(forbidden_topics), "
            + "blocked_words = VALUES(blocked_words), no_promises = VALUES(no_promises), harmful = VALUES(harmful), message = VALUES(message), "
            + "shared_with_clients = VALUES(shared_with_clients), updated_by = VALUES(updated_by), updated_date = CURRENT_TIMESTAMP",
            [space, rules.business, rules.onlyWork ? 1 : 0, JSON.stringify(rules.competitors), rules.speakWell ? 1 : 0, JSON.stringify(rules.forbiddenTopics),
             JSON.stringify(rules.blockedWords), rules.noPromises ? 1 : 0, rules.harmful, rules.message, shared ? 1 : 0, viewer.userId]);
        const old = before === null ? defaultRules(config.AI.RULES, false) : rulesOf(before);
        const changed = !sameRules(old, rules) || Boolean(before?.shared_with_clients) !== shared;
        return { ...(await this.view(viewer, language)), changed };
    }

    /**
     * GET /ai/rules/stopped: the questions and answers the rules stopped here in the last [days] days, newest first ([limit] from
     * [offset]), how many of each rule, and who asked (the text is never kept). Needs ai.rules.
     */
    async stopped(viewer: AIViewer, days: number, limit: number, offset: number) {
        if (!(await this.mayManage(viewer))) {
            throw AIRequestError.forbidden(`Seeing the questions stopped needs the permission ${AI_RULES_PERMISSION}`);
        }
        const space = this.spaceOfRequest() ?? PLATFORM_SPACE;
        const ds = await Database.getInstance();
        const [counts, rows] = await Promise.all([
            ds.query("SELECT rule, COUNT(*) AS count FROM ai_stopped_questions WHERE space = ? "
                + "AND created_date >= DATE_SUB(CURRENT_TIMESTAMP, INTERVAL ? DAY) GROUP BY rule", [space, days]),
            ds.query(
                "SELECT s.id, s.rule, s.detail, s.stage, s.created_date, s.user_id, u.first_name, u.last_name, u.email FROM ai_stopped_questions s "
                + "LEFT JOIN users u ON u.id = s.user_id WHERE s.space = ? AND s.created_date >= DATE_SUB(CURRENT_TIMESTAMP, INTERVAL ? DAY) "
                + "ORDER BY s.id DESC LIMIT ? OFFSET ?",
                [space, days, limit, offset]),
        ]);
        const byRule = Object.fromEntries(STOP_RULES.map(rule => [rule, 0])) as Record<StopRule, number>;
        for (const row of counts as Array<{ rule: string; count: number | string }>) {
            if ((STOP_RULES as readonly string[]).includes(row.rule)) byRule[row.rule as StopRule] = Number(row.count);
        }
        return {
            days,
            total: Object.values(byRule).reduce((sum, count) => sum + count, 0),
            by_rule: byRule,
            items: (rows as any[]).map(row => ({
                id: String(row.id),
                rule: row.rule,
                detail: row.detail ?? null,
                stage: row.stage,
                date: row.created_date,
                person: row.user_id === null ? null
                    : { id: String(row.user_id), name: `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim() || row.email || null },
            })),
        };
    }

    /** Records that [stop] happened to a question of [viewer] here (never its text). A failure is logged: the answer goes on. */
    async record(viewer: AIViewer, stop: Stop): Promise<void> {
        try {
            const ds = await Database.getInstance();
            await ds.query("INSERT INTO ai_stopped_questions (space, user_id, rule, detail, stage) VALUES (?, ?, ?, ?, ?)",
                [this.spaceOfRequest() ?? PLATFORM_SPACE, viewer.userId, stop.rule, stop.detail?.slice(0, 120) ?? null, stop.stage]);
        } catch (error) {
            await insertLogBackend("record", "AIRulesService", `A stopped question could not be recorded: ${error instanceof Error ? error.message : String(error)}`,
                500, "ERROR", viewer.userId, null).catch(() => undefined);
        }
    }

    /**
     * The check of a question before the model: the blocked words and the competitors in code, then (AI.RULES.CHECK.ENABLED) a
     * safety model for the harmful content when AI.RULES.CHECK.SAFETY_PROFILE is set, and the check of the topic, the forbidden
     * topics and (strict, without a safety model) the harmful content. Answers the rule it broke (null: none) and the credits of
     * the checks, and whether its topic was checked. A check that cannot answer lets the question go on (the rules of the prompt
     * still apply), and logs it.
     */
    async checkQuestion(viewer: AIViewer, rules: CompanyRules, message: string, call: RulesCall): Promise<Checked> {
        const coded = await this.checkWords(rules, message);
        if (coded !== null) return { stop: coded, credits: 0, checked: true };
        return this.askCheck(viewer, rules, message, call);
    }

    /**
     * The part of the check that is only code (nothing goes to a model, so it costs nothing): the blocked words, the competitors and
     * the obvious topics from outside the company (3.1.25, see OutsideTopics).
     */
    async checkWords(rules: CompanyRules, message: string): Promise<Stop | null> {
        const coded = findStop(rules, message, "question");
        if (coded !== null || !rules.onlyWork) return coded;
        return outsideTopic(message, `${await this.companyName() ?? ""} ${rules.business}`) === null ? null : { rule: "off_topic", detail: null, stage: "question" };
    }

    /** 3.1.25: whether the platform still pays the check for [userId] today (AI.RULES.CHECK.FREE_PER_DAY). */
    private async paidByPlatform(userId: string | null): Promise<boolean> {
        const most = config.AI.RULES.CHECK.FREE_PER_DAY;
        if (most <= 0 || userId === null) return false;
        const ds = await Database.getInstance();
        const [row] = await ds.query("SELECT COUNT(*) AS total FROM ai_usage WHERE user_id = ? AND purpose = 'chat:rules' AND created_date >= CURDATE()", [userId]);
        return Number(row?.total ?? 0) < most;
    }

    /** The part of the check a model answers (see checkQuestion). */
    async askCheck(viewer: AIViewer, rules: CompanyRules, message: string, call: RulesCall): Promise<Checked> {
        const settings = config.AI.RULES.CHECK;
        // Nobody can say what is "outside" of a business nobody named: without a company and without AI.RULES.DEFAULTS.BUSINESS the
        // model guessed, and stopped good questions (a study app: "when is my biology exam?"). The obvious topics are still stopped in code.
        if (rules.onlyWork && rules.business === "" && await this.companyName() === null) rules = { ...rules, onlyWork: false };
        if (!settings.ENABLED || (settings.SAFETY_PROFILE === "" && !needsTopicCheck(rules))) return { stop: null, credits: 0, checked: false };
        let credits = 0;
        const base = {
            userId: viewer.userId, tier: call.tier, language: call.language, free: await this.paidByPlatform(viewer.userId ?? null),
            onCredits: (charged: number) => { credits += charged; },
        };
        try {
            if (settings.SAFETY_PROFILE !== "") {
                const result = await getAIClient(settings.SAFETY_PROFILE).chat(
                    { messages: [{ role: "user", content: message }], maxTokens: 20, temperature: 0 }, { purpose: "chat:rules", ...base });
                const lines = result.text.trim().split(/\s*\n\s*/);
                if (/^unsafe\b/i.test(lines[0] ?? "")) return { stop: { rule: "harmful", detail: lines[1]?.slice(0, 40) || null, stage: "question" }, credits, checked: true };
            }
            const harmfulToo = rules.harmful === "strict" && settings.SAFETY_PROFILE === "";
            if (!rules.onlyWork && rules.forbiddenTopics.length === 0 && !harmfulToo) return { stop: null, credits, checked: false };
            const stop = await this.checkTopic(viewer, rules, message, harmfulToo, settings.PROFILE || call.profile, base, call.subject ?? "question");
            return { stop, credits, checked: true };
        } catch (error) {
            if (!(error instanceof AIError) || !CHECK_FAILURES.has(error.code)) throw error;
            await insertLogBackend("checkQuestion", "AIRulesService", `The check of the rules could not answer (${error.code}): the question went on`,
                503, "WARN", viewer.userId, null).catch(() => undefined);
            return { stop: null, credits, checked: false };
        }
    }

    /** The check of the topic and the forbidden topics (and the harmful content when [harmfulToo]) with the prompt ai.rules.check. */
    private async checkTopic(viewer: AIViewer, rules: CompanyRules, message: string, harmfulToo: boolean, profile: string,
                             base: { userId: string; tier: AITier; language: Language; free: boolean; onCredits: (charged: number) => void },
                             subject: "question" | "agent_task"): Promise<Stop | null> {
        const prompt = await prompts.get(RULES_CHECK_PROMPT).render({}, { userId: viewer.userId, role: viewer.role ?? null });
        const topics = rules.forbiddenTopics.map(topic => `- ${topic.name}${topic.example ? ` (for example: ${topic.example})` : ""}`);
        const content = [
            `Business: ${rules.business || `${await this.companyName() ?? "a company"} (what it does is not written)`}`,
            `Forbidden topics:${topics.length > 0 ? `\n${topics.join("\n")}` : " none"}`,
            ...(subject === "agent_task" ? ["It is a task for an agent that works in the app of the company, with the permissions of the person."] : []),
            `Question:\n${fenceUntrusted(message, "question")}`,
            "Answer with the JSON only.",
        ].join("\n");
        const { value } = await getAIClient(profile).structured<Sorted>(
            prompt.toRequest([{ role: "user", content }], { maxTokens: 90 }), sortedSchema(harmfulToo, rules.forbiddenTopics.map(topic => topic.name).filter(name => name !== NO_TOPIC)),
            { ...prompt.context({ purpose: "chat:rules", userId: viewer.userId }), ...base }, { maxAttempts: 2, schemaName: "sorted" });
        if (value.kind === "harmful") return { rule: "harmful", detail: null, stage: "question" };
        const topic = value.topic === NO_TOPIC ? undefined : rules.forbiddenTopics.find(one => one.name === value.topic);
        if (topic !== undefined) return { rule: "forbidden_topic", detail: topic.name, stage: "question" };
        if (value.kind === "outside" && rules.onlyWork) return { rule: "off_topic", detail: null, stage: "question" };
        return null;
    }

    /** The check of an answer after the model: the blocked words and the competitors again (null: it keeps the rules). */
    checkAnswer(rules: CompanyRules, text: string): Stop | null {
        return findStop(rules, text, "answer");
    }
}

let instance: AIRulesService | null = null;

export function aiRulesService(): AIRulesService {
    instance ??= new AIRulesService();
    return instance;
}
