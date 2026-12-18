import { config } from "@TenshiJS/index";
import { AIAppLevel } from "@TenshiJS/config/ConfigManager";
import { getAIClient } from "@TenshiJS/ai/AI";
import type { AICallContext } from "@TenshiJS/ai/AIClient";
import { AIChatRequest, AIChatResult, addUsage } from "@TenshiJS/ai/AITypes";
import { AI_TIERS, AITier, aiTierService } from "@TenshiJS/ai/AITiers";
import { isAIPieceOn, pieceState } from "@TenshiJS/ai/AIFeatures";
import { AICreditsError, isAIError } from "@TenshiJS/ai/AIErrors";
import { prompts } from "@TenshiJS/ai/prompts/PromptRegistry";
import { APP_PROMPT } from "@TenshiJS/ai/agents/exam/AgentExam";
import { agentModelService } from "@TenshiJS/ai/agents/exam/AgentModels";
import { appToolsFor } from "@TenshiJS/ai/agents/AppTools";
import { estimateTextTokens } from "@TenshiJS/ai/AIClient";
import { fittingTools } from "@TenshiJS/ai/agents/FittingTools";
import { AITool, ToolLoopResult } from "@TenshiJS/ai/tools/ToolLoop";
import { claimsAChange } from "@TenshiJS/ai/tools/DoneClaims";
import { callCardsOf } from "@TenshiJS/ai/agents/CallCards";
import type { ToolCard } from "@TenshiJS/modules/defineModule";
import { AIViewer, UsedTool, usedTool } from "@TenshiJS/ai/memory/ConversationStore";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";
import { permissionCheckOf } from "@TenshiJS/rbac/UserIdentity";
import { Language, LANGUAGE_NAMES } from "@TenshiJS/i18n/Languages";

/*
    3.1.23, the chat uses the app (d28 to d31). One engine, two doors: the chat and the agents use the same tools of the
    app (AppTools: the ones the modules declare and the role of the person may use, run as the person) and the same approval.

        availability   why the app cannot be used here (the piece, the plan, the model) and with which levels of AI
        toolsFor       the tools of a question: with the level "read" only the ones that read. The search of the sources is
                       not one of them: the chat already reads the sources, when the company and the person let it
        ask            the question to the model with those tools. What reads runs alone; the first call that changes
                       something ends it ("pending"), and AIChatService turns it into a run that waits (the agent "chat")

    The model is the one of the agents (AI.AGENTS.PROFILE, or the one of the chat), and it must have passed the exam
    (AI.AGENTS.EXAM): a chat whose model did not pass goes on only talking.
*/

/** The run of agents of a change the chat waits for (tenshi/builtin/ai/agents/ChatRun.ts). */
export const CHAT_RUN = "chat";

/** Why the app cannot be used: off here (its piece, the agents or the queue), not in the plan, or its model. */
export type AppUnavailable = "app_off" | "not_in_plan" | "model_not_fit" | "model_examining";

export interface AppAvailability {
    reason: AppUnavailable | null;
    /** The levels of AI whose model may work in the app for this plan */
    tiers: Record<AITier, boolean>;
}

/** What a question takes to the app. */
export interface AppAccess {
    profile: string;
    level: AIAppLevel;
    tools: AITool[];
}

/** Told what happens while the answer is made (the events of the stream). */
export interface AppLive {
    onDelta?: (text: string) => void;
    onTool?: (name: string, status: string) => void;
    /** The pieces sent so far are not the answer: it is written again */
    onRestart?: () => void;
}

/** What the model did with a question. */
export interface AppAnswer {
    result: AIChatResult;
    tools: UsedTool[];
    /** What its tools answered (never stored) */
    outputs: string[];
    /** 3.1.25: what the chat draws under the answer (the query of a report), as its tools say */
    cards: ToolCard[];
    /** The answer says that something was done, and nothing was */
    unconfirmed: boolean;
    /** The loop that waits for an approval (null: the model answered) */
    pending: ToolLoopResult | null;
}

/** What the model may answer with when its general knowledge is off. */
const ONLY_GIVEN = "Answer only with what the tools and the numbered sources give you; for anything else, say that you do not have that information.";

/** What the definitions of [tools] take of the window of the model: they go with every call. */
export function toolTokens(tools: AITool[]): number {
    return estimateTextTokens(JSON.stringify(tools.map(tool => tool.definition)));
}

export class AIAppService {
    async availability(userId: string | null): Promise<AppAvailability> {
        const none = { standard: false, advanced: false };
        if (!isAIPieceOn("app")) return { reason: "app_off", tiers: none };
        const access = await aiTierService().accessOfUser(userId);
        if (pieceState("app", access) === "not_in_plan") return { reason: "not_in_plan", tiers: none };
        const tiers = { ...none };
        let examining = false;
        for (const tier of AI_TIERS) {
            const profile = await aiTierService().agentProfileFor(tier, access).catch((error: unknown) => {
                // A level the plan does not include, paused, or without credits: the chat answers it with its own words
                if (isAIError(error) || error instanceof AICreditsError) return null;
                throw error;
            });
            if (profile === null) continue;
            const model = await agentModelService().ofProfile(profile);
            tiers[tier] = model.allowed;
            examining ||= model.state === "examining";
        }
        // A level that cannot be used now for another reason (no credits) is not a problem of the model
        const reason = tiers.standard || tiers.advanced ? null : examining ? "model_examining"
            : (await agentModelService().ofProfile()).allowed ? null : "model_not_fit";
        return { reason, tiers: reason === null && !tiers.standard && !tiers.advanced ? { standard: true, advanced: false } : tiers };
    }

    /** 3.2.2: whether the model [model] a person picked may work in the app (with AI.AGENTS.PROFILE, the one of the agents does it). */
    async worksWith(userId: string | null, tier: AITier, model: string): Promise<boolean> {
        const tiers = aiTierService();
        const profile = await tiers.agentProfileFor(tier, await tiers.accessOfUser(userId), model).catch((error: unknown) => {
            // It cannot be used now (its plan, a pause or no credits): the chat says why when it asks for the model
            if (isAIError(error) || error instanceof AICreditsError) return null;
            throw error;
        });
        return profile === null || (await agentModelService().ofProfile(profile)).allowed;
    }

    /** The tools of the app for a question of [userId] with [level]; [request] picks the ones that fit when there are too many. */
    async toolsFor(userId: string, level: AIAppLevel, request: string): Promise<AITool[]> {
        return appToolsFor(userId, currentOrganizationId(), {
            request, accepts: tool => (level === "approve" || tool.readOnly === true) && !/^\/rag(\/|$)/.test(tool.binding.path),
        });
    }

    /** The ones of [tools] that fit in [tokens] of the window of the model, the closest to [request] first (none: []). */
    async fitting(tools: AITool[], request: string, tokens: number): Promise<AITool[]> {
        const named = tools.map(tool => ({ name: tool.definition.name, description: tool.definition.description, tool }));
        return (await fittingTools(named, request, tools.length, { tokens, of: item => toolTokens([item.tool]) })).map(item => item.tool);
    }

    /** The block of the app for the system prompt (the prompt ai.chat.app). */
    async systemBlock(viewer: AIViewer, language: Language, general: boolean): Promise<string> {
        const prompt = await prompts.get(APP_PROMPT).render(
            { today: todayText(), language: LANGUAGE_NAMES[language] }, { userId: viewer.userId, role: viewer.role ?? null });
        return general ? prompt.text : `${prompt.text}\n- ${ONLY_GIVEN}`;
    }

    /** Asks [request] (the person wrote [asked]) to the model of [app] with its tools; [live] follows it. */
    async ask(viewer: AIViewer, app: AppAccess, asked: string, request: AIChatRequest, context: AICallContext, live: AppLive = {}): Promise<AppAnswer> {
        const client = getAIClient(app.profile);
        const started = Date.now();
        let credits = 0;
        const call: AICallContext = {
            ...context, can: permissionCheckOf(viewer.userId, currentOrganizationId()),
            onCredits: charged => { credits += charged; },
        };
        const loop = await client.runTools(request, app.tools, call, {
            maxSteps: config.AI.AGENTS.MAX_TOOL_STEPS, asked, onDelta: live.onDelta, onTool: live.onTool, onRestart: live.onRestart,
        });
        const tools = loop.toolCalls.map(usedTool);
        const outputs = loop.toolCalls.filter(record => record.status === "ok").map(record => record.output);
        const cards = await callCardsOf(loop.toolCalls.filter(record => record.status === "ok").map(record => record.call), viewer.userId);
        const answer = (result: AIChatResult, usage = loop.usage): AIChatResult =>
            ({ ...result, toolCalls: [], usage, credits, latencyMs: Date.now() - started });
        // Stopped by the person: what it wanted to change is not asked
        if (loop.status === "awaiting_approval" && !request.signal?.aborted) return { result: answer(loop.result), tools, outputs, cards, unconfirmed: false, pending: loop };
        if (loop.status !== "max_steps") return { result: answer(loop.result), tools, outputs, cards, unconfirmed: loop.unconfirmed, pending: null };
        // It reached the limit of steps: it answers with what it read, without more tools
        const last = { ...request, messages: loop.messages, tools: app.tools.map(tool => tool.definition), toolChoice: "none" as const };
        const result = live.onDelta ? await client.chatStream(last, call, live.onDelta) : await client.chat(last, call);
        const changed = loop.toolCalls.some(record => record.status === "ok" && app.tools.some(tool => tool.sideEffects && tool.definition.name === record.call.name));
        return { result: answer(result, addUsage(loop.usage, result.usage)), tools, outputs, cards, unconfirmed: !changed && claimsAChange(result.text, asked), pending: null };
    }
}

/** Today for the model: 2026-12-15 (Tuesday). */
export function todayText(now: Date = new Date()): string {
    return `${now.toISOString().slice(0, 10)} (${now.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })})`;
}

let instance: AIAppService | null = null;

export function aiAppService(): AIAppService {
    instance ??= new AIAppService();
    return instance;
}
