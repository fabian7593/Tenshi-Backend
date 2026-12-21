import { config } from "@TenshiJS/index";
import { AIViewer, ConversationStore } from "@TenshiJS/ai/memory/ConversationStore";
import { UsageFilter, UsageRepository } from "@TenshiJS/ai/usage/UsageRepository";
import { FeedbackRepository } from "@TenshiJS/ai/feedback/FeedbackRepository";
import { AIShareService } from "@TenshiJS/builtin/ai/services/AIShareService";
import { conversationRowToResponse, conversationToResponse, marginReportToResponse, summaryRowToResponse, totalsToResponse, usageRowToResponse, UsageView } from "@TenshiJS/builtin/ai/dtos/AIResponseDTO";
import { nextDay, parseDay, UsageScope, UsageSummaryQuery } from "@TenshiJS/builtin/ai/dtos/AIRequestDTO";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";
import { getMarginService } from "@TenshiJS/ai/margin/MarginService";
import { isModuleActive, isModuleLoaded } from "@TenshiJS/modules/ModuleRegistry";
import { openQuestions } from "@TenshiJS/ai/memory/OpenQuestions";
import { RunRepository } from "@TenshiJS/ai/agents/RunRepository";
import { ragService } from "@TenshiJS/ai/rag/RagService";
import { conversationSpaceOf } from "@TenshiJS/ai/rag/RagSpace";
import { aiMemoryService } from "@TenshiJS/builtin/ai/services/AIMemoryService";

/*
    Reads what the AI routes saved: conversations (with the runs of agents in them) and usage.
    The runs are read by AIRunService (GET /ai/runs, GET /ai/runs/:id).

    Who reads which usage (GET /ai/usage and GET /ai/usage/summary):

      mine           everybody: their own calls (in multi-tenant mode, those of the active organization)
      organization   multi-tenant, with the permission ai.usage_organization: every call of the active
                     organization, or one person of it with user_id
      platform       the super admin: every call, or one person with user_id

    The customers (mine, organization) see credits, tokens and the profile; the provider and the model
    only when AI.USAGE.CUSTOMERS_SEE is "models". The real cost in dollars is only for the platform.

    3.2.5: the platform's own use (the row without organization or person: the exams, the calls of the system) is never
    charged; the summary of the platform says what it would cost in credits (credits_equivalent), with the rates of now.
*/

/** Who reads the usage and what they may read (the controller fills it from the token). */
export interface UsageReader {
    userId: string;
    /** The super admin: every organization, the models and the real cost */
    isPlatform: boolean;
    /** The active organization of the request (multi-tenant), else null */
    organizationId: string | null;
    /** Has the permission ai.usage_organization in the active organization */
    canReadOrganization: boolean;
}

export class AIRecordsService {
    private conversations: ConversationStore | null = null;
    private usage: UsageRepository | null = null;
    private votes: FeedbackRepository | null = null;
    private sharing: AIShareService | null = null;

    async conversation(viewer: AIViewer, id: string) {
        const store = this.store();
        // Mine (the super admin reads any), else 3.1.11 one shared with me: read only, with its owner
        const own = await store.findOwned(id, viewer);
        const shared = own === null ? await this.shares().sharedOf(viewer, id) : null;
        const conversation = own ?? shared?.conversation ?? null;
        if (conversation === null) {
            throw AIRequestError.notFound("Conversation");
        }
        const messages = await store.messagesOf(conversation.id);
        // 3.1.10: what the reader said of each answer
        const answers = messages.filter(message => message.role === "assistant").map(message => Number(message.id));
        // 3.1.23: its runs as they are now, so the screen draws the change that waits for an approval (only for who asked for them)
        const runs = await new RunRepository().ofUser(viewer.userId, [...new Set(messages.flatMap(message => message.run_id ?? []))]);
        // 3.2.3: the super admin reads the ones of others, and only reads them too
        const owner = shared?.owner ?? (String(conversation.user_id) === viewer.userId ? null : await this.shares().ownerOf(conversation));
        // Phase 4: what the memory kept with each answer, only for its owner (the memories are private)
        const kept = owner === null ? await aiMemoryService().keptIn(viewer, conversation.id) : new Map();
        return conversationToResponse(conversation, messages, await this.feedback().ofMessages(viewer.userId, answers), owner, runs, kept);
    }

    /** 3.1.7: a page of my conversations, the last used first ([q]: a text in the title). Always mine, also for the super admin. */
    async conversationPage(viewer: AIViewer, page: number, size: number, q: string | null) {
        const { rows, total } = await this.store().page(viewer.userId, page, size, q);
        return { data: rows.map(conversationRowToResponse), pagination: { total, page, size, total_pages: Math.ceil(total / size) } };
    }

    /** 3.1.7: renames one of my conversations (only its owner: another one answers 404). */
    async renameConversation(viewer: AIViewer, id: string, title: string) {
        const store = this.store();
        return conversationRowToResponse(await store.rename(await this.ownConversation(viewer, id), title));
    }

    /**
     * 3.1.7: deletes one of my conversations, its messages and (3.1.9) its attachments for good (only its owner). While a run of agents
     * still works in it (queued, running or paused) it answers 409: close or cancel the run first.
     */
    async deleteConversation(viewer: AIViewer, id: string) {
        const store = this.store();
        const conversation = await this.ownConversation(viewer, id);
        // 3.1.27: an answer that is being written stops (and is not saved)
        await openQuestions().stop(conversation.id);
        if (await store.activeRuns(conversation.id) > 0) {
            throw AIRequestError.conflict("A run of agents still works in this conversation: close or cancel it first");
        }
        // 3.1.9: its attachments go with it, for good (also with the module rag off, while its tables exist)
        if (isModuleLoaded("rag")) await ragService().purgeSpace(conversationSpaceOf(conversation.id));
        await store.remove(conversation.id);
        return { id: conversation.id, deleted: true };
    }

    /** A conversation the viewer owns (the super admin reads every one, but changes only its own). */
    private async ownConversation(viewer: AIViewer, id: string) {
        const conversation = await this.store().findOwned(id, { ...viewer, isAdmin: false });
        if (conversation === null) {
            throw AIRequestError.notFound("Conversation");
        }
        return conversation;
    }

    private shares(): AIShareService {
        this.sharing = this.sharing ?? new AIShareService();
        return this.sharing;
    }

    private feedback(): FeedbackRepository {
        this.votes = this.votes ?? new FeedbackRepository();
        return this.votes;
    }

    private store(): ConversationStore {
        this.conversations = this.conversations ?? new ConversationStore();
        return this.conversations;
    }

    /**
     * A page of usage rows and the totals. A user sees their own (of the active organization); the
     * super admin sees everybody, or one user with [filterUserId].
     */
    async usagePage(reader: UsageReader, page: number, size: number, filterUserId: string | null) {
        const repository = this.repository();
        const scope: UsageScope = reader.isPlatform ? "platform" : "mine";
        const filter: UsageFilter = reader.isPlatform
            ? { userId: filterUserId, organizationId: null }
            : { userId: reader.userId, organizationId: reader.organizationId };
        const view = usageViewOf(scope);
        const [{ rows, total }, totals] = await Promise.all([repository.page(filter, page, size), repository.totals(filter)]);
        return {
            data: {
                scope: filter.userId === null ? "all" : "user",
                totals: totalsToResponse(totals, view),
                rows: rows.map(row => usageRowToResponse(row, view)),
            },
            pagination: { total, page, size, total_pages: Math.ceil(total / size) },
        };
    }

    /** The usage of a period grouped by day, purpose, profile, user, model or organization (see the top). */
    async usageSummary(reader: UsageReader, query: UsageSummaryQuery) {
        const view = usageViewOf(query.scope);
        if (query.group === "model" && !view.models) {
            throw AIRequestError.forbidden("Only the platform sees the models (AI.USAGE.CUSTOMERS_SEE is \"tiers\")");
        }
        if ((query.group === "organization" || query.group === "prompt") && query.scope !== "platform") {
            throw AIRequestError.invalid(`group_by ${query.group} is only for the scope platform`, "group_by", "invalid");
        }
        const filter: UsageFilter = {
            ...summaryOwnerOf(reader, query),
            from: parseDay(query.from),
            // The last day is included: the filter ends at the start of the next one
            to: nextDay(parseDay(query.to)!),
        };
        const repository = this.repository();
        const [rows, totals] = await Promise.all([repository.summary(filter, query.group), repository.totals(filter)]);
        const labels = await repository.labels(query.group, rows.map(row => row.key));
        const equivalent = query.scope === "platform" && ["organization", "user"].includes(query.group) && rows.some(row => row.key === null)
            ? await this.creditsEquivalent(repository, filter, query.group) : undefined;
        return {
            scope: query.scope,
            group_by: query.group,
            from: query.from,
            to: query.to,
            totals: totalsToResponse(totals, view),
            rows: rows.map(row => row.key === null
                ? summaryRowToResponse(row, null, view, equivalent)
                : summaryRowToResponse(row, labels.get(row.key) ?? null, view)),
        };
    }

    /**
     * 3.2.5: the credits the platform's own use would cost (the rows without a key of [group]), with the rate of each model.
     * null: without the module credits, or a model has no rate.
     */
    private async creditsEquivalent(repository: UsageRepository, filter: UsageFilter, group: UsageSummaryQuery["group"]): Promise<number | null> {
        if (!isModuleActive("credits")) return null;
        // Loaded here: the credits import the AI layer
        const { creditService } = require("tenshi/credits/CreditService");
        const { creditsOf } = require("tenshi/credits/CreditMath");
        try {
            let credits = 0;
            for (const used of await repository.tokensWithoutKey(filter, group)) {
                const rate = await creditService().repository.rateFor(used.provider, used.model);
                credits += creditsOf(rate, { inputTokens: used.inputTokens, outputTokens: used.outputTokens });
            }
            return credits;
        } catch {
            return null;
        }
    }

    /**
     * 3.1.2, GET /ai/margins: what each credit brings, the margin of each model and the AI cost of each
     * plan, read now (the platform only). Without the module credits nothing is sold: 409 says so.
     */
    async margins(reader: UsageReader) {
        if (!reader.isPlatform) throw AIRequestError.forbidden("Only the platform (the super admin) sees the margins");
        if (!isModuleActive("credits")) throw AIRequestError.conflict("The margins need the module credits: without it nothing sells AI");
        const service = getMarginService();
        service.invalidate();
        return marginReportToResponse(await service.report());
    }

    private repository(): UsageRepository {
        this.usage = this.usage ?? new UsageRepository();
        return this.usage;
    }
}

/** The user and the organization a summary of [query.scope] reads (403 when [reader] may not). Also the feedback (3.1.10). */
export function summaryOwnerOf(reader: UsageReader, query: Pick<UsageSummaryQuery, "scope" | "userId">): Pick<UsageFilter, "userId" | "organizationId"> {
    if (query.scope === "mine") {
        return { userId: reader.userId, organizationId: reader.organizationId };
    }
    if (query.scope === "organization") {
        if (reader.organizationId === null) {
            throw AIRequestError.invalid("The scope organization needs an active organization (multi-tenant mode)", "scope", "invalid");
        }
        if (!reader.canReadOrganization && !reader.isPlatform) {
            throw AIRequestError.forbidden("Seeing the usage of the organization needs the permission ai.usage_organization");
        }
        return { userId: query.userId, organizationId: reader.organizationId };
    }
    if (!reader.isPlatform) {
        throw AIRequestError.forbidden("Only the platform (the super admin) sees the usage of every organization");
    }
    return { userId: query.userId, organizationId: null };
}

/** What the readers of [scope] see (see the top). Also the feedback (3.1.10). */
export function usageViewOf(scope: UsageScope): UsageView {
    const platform = scope === "platform";
    return { models: platform || config.AI.USAGE.CUSTOMERS_SEE === "models", cost: platform };
}
