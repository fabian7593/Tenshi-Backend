import { NextFunction, Request, Response } from "express";
import ConfigManager, { AI_CHAT_PIECES, AI_FEATURE_PIECES, AI_PLAN_FEATURE_PIECES, AIFeaturesConfig, AppConfig } from "tenshi/config/ConfigManager";
import HttpAction from "tenshi/helpers/HttpAction";
import { ConstMessagesJson, ConstStatusJson } from "tenshi/consts/Const";
import { getMessage } from "tenshi/utils/jsonUtils";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { aiTierService, TierAccess } from "tenshi/ai/AITiers";

/*
    3.1.14, the switches of the AI. Each piece of the module ai is on or off in the configuration, and a plan may have
    to include it:

        "FEATURES": { "CHAT": true, "ATTACHMENTS": true, "AGENTS": true, "COMPLETE": true,
                      "SEARCH": true, "SHARE": true, "FEEDBACK": true },
        "PLAN_FEATURES": ["agents", "complete", "share"]

    3.1.19: the web is a piece of the chat that is on only while the platform has a search provider (AI.WEB.PROVIDER).

    - A piece that is off does not exist for the people: its routes answer 404 (like a module that is off) and
      GET /ai/features says "off", so the web does not show it. Its tables stay: turning it on again months later
      finds everything as it was. Attachments, sharing and the useful / not useful marks live in the chat: with the
      chat off they are off too, and the search finds only the sources.
    - PLAN_FEATURES (only while the module billing is on): the pieces a plan must include, with the plan feature
      "ai_<piece>" ("ai_agents"). A plan without it answers 403 and GET /ai/features says "not_in_plan" (the web
      offers a better plan). The chat is never by plan: the plan controls it with its credits and its levels.
    - The sources are the module rag (MODULES.rag), and the search by meaning needs the module embeddings: without
      it the search works by words.
*/

export const AI_PIECES = AI_FEATURE_PIECES;
export type AIPiece = typeof AI_PIECES[number];
export const AI_PLAN_PIECES: readonly AIPiece[] = AI_PLAN_FEATURE_PIECES;

/** What a person finds of a piece: usable, off in the configuration, or not in the plan of its owner. */
export type AIPieceState = "on" | "off" | "not_in_plan";

/** The plan feature that includes [piece] ("ai_agents"). */
export function planFeatureOf(piece: AIPiece): string {
    return `ai_${piece}`;
}

function aiConfig(config?: AppConfig) {
    return (config ?? ConfigManager.getInstance().getConfig()).AI;
}

/** The switch of [piece] alone (AI.FEATURES.<PIECE>). */
export function switchOf(features: AIFeaturesConfig, piece: AIPiece): boolean {
    return features[piece.toUpperCase() as keyof AIFeaturesConfig] !== false;
}

/** Whether [piece] is on in the configuration (AI.FEATURES), counting the chat for the pieces that live in it. */
export function isAIPieceOn(piece: AIPiece, config?: AppConfig): boolean {
    const features = aiConfig(config).FEATURES;
    if (!switchOf(features, piece)) return false;
    // 3.1.19: the web needs a search provider of the platform (AI.WEB.PROVIDER)
    if (piece === "web" && aiConfig(config).WEB.PROVIDER === "none") return false;
    // 3.1.23: what the chat changes in the app waits in a run: it needs the agents and the queue
    if (piece === "app" && (!switchOf(features, "agents") || !isModuleActive("queue"))) return false;
    // 3.1.25: the questions to the data are of the module reports
    if (piece === "reports" && !isModuleActive("reports")) return false;
    return !(AI_CHAT_PIECES as readonly string[]).includes(piece) || switchOf(features, "chat");
}

/** Whether a plan must include [piece] to use it (AI.PLAN_FEATURES, while the module billing is on). */
export function isAIPieceByPlan(piece: AIPiece, config?: AppConfig): boolean {
    return isModuleActive("billing") && (aiConfig(config).PLAN_FEATURES as readonly string[]).includes(piece);
}

/** What [access] (the plan of an owner) finds of [piece]. */
export function pieceState(piece: AIPiece, access: Pick<TierAccess, "features">, config?: AppConfig): AIPieceState {
    if (!isAIPieceOn(piece, config)) return "off";
    // 3.1.23: the app in the chat is in the plans that include the agents
    if (piece === "app") return pieceState("agents", access, config);
    if (!isAIPieceByPlan(piece, config) || access.features === null) return "on";
    return access.features.includes(planFeatureOf(piece)) ? "on" : "not_in_plan";
}

/** 3.1.17: whether the owner of [userId] may use [piece] now (on, and in its plan when the plan must include it). */
export async function isAIPieceUsable(piece: AIPiece, userId: string): Promise<boolean> {
    if (!isAIPieceOn(piece)) return false;
    if (!isAIPieceByPlan(piece)) return true;
    return pieceState(piece, await aiTierService().accessOfUser(userId)) === "on";
}

/** GET /ai/features: what the owner of [userId] finds of each piece, the sources (module rag) and the search by meaning. */
export async function featuresOf(userId: string | null) {
    const access = await aiTierService().accessOfUser(userId);
    const config = ConfigManager.getInstance().getConfig();
    const pieces = Object.fromEntries(AI_PIECES.map(piece => [piece, pieceState(piece, access, config)]));
    return {
        plan: access.plan,
        features: { ...pieces, sources: isModuleActive("rag") ? "on" : "off" } as Record<AIPiece | "sources", AIPieceState>,
        search_mode: isModuleActive("embeddings") ? "hybrid" : "keywords",
        // The pieces a plan must include (the editor of plans shows their switch: the features ai_<piece>)
        by_plan: isModuleActive("billing") ? [...config.AI.PLAN_FEATURES] : [],
        free_plan_paid_models: config.AI.FREE_PLAN_PAID_MODELS,
    };
}

/** The message of a 403 not_in_plan (for developers: the screen reads the reason). */
export const notInPlanText = (piece: AIPiece): string => `The plan does not include this AI feature (${piece}): change the plan to use it.`;

/**
 * The gate of the routes of [piece]: 404 while it is off (the text of a module that is off, named "ai.<piece>"),
 * 403 when the plan of the owner of the request does not include it. A request without a person goes on: the route
 * answers it (400 or 401). 3.2.3: with byPlan false only the switch is asked, for a route that looks at the plan by itself.
 */
export function aiPieceGate(piece: AIPiece, byPlan: boolean = true) {
    return function aiPiece(req: Request, res: Response, next: NextFunction) {
        if (!isAIPieceOn(piece)) {
            const text = getMessage(ConstMessagesJson.MODULE_DISABLED).split("{module}").join(`ai.${piece}`);
            return new HttpAction(res).dynamicErrorMessageDirectly(ConstStatusJson.NOT_FOUND, text);
        }
        if (!byPlan || !isAIPieceByPlan(piece)) return next();
        const userId = res.locals.jwtData?.id;
        aiTierService().accessOfUser(userId === undefined || userId === null ? null : String(userId)).then(access => {
            if (pieceState(piece, access) === "on") return next();
            return new HttpAction(res).dynamicErrorMessageDirectly(ConstStatusJson.FORBIDDEN, notInPlanText(piece), { reason: "not_in_plan", feature: piece });
        }, next);
    };
}
