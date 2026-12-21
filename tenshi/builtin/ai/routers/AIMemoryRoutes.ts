import type { NextFunction } from "express";
import { config } from "@TenshiJS/index";
import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import HttpAction from "@TenshiJS/helpers/HttpAction";
import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { getMessage } from "@TenshiJS/utils/jsonUtils";
import AIMemoryController from "@TenshiJS/builtin/ai/controllers/AIMemoryController";
import { isMemoryOn } from "@TenshiJS/builtin/ai/services/AIMemoryService";
import { AI_MEMORY_PERMISSION } from "@TenshiJS/builtin/ai/utils/AIMemoryText";
import { AI_KNOWLEDGE_PERMISSION } from "@TenshiJS/builtin/ai/utils/AIPermissions";

/*
    The routes of the memory across conversations, with what each one reads and answers for the OpenAPI. The list is over the class.
*/

const ITEM = {
    id: 12, text: "Prefers the weekly reports as a table", source: "asked", conversation_id: "4f0f0f6e-0d1a-4c55-8a7e-6a1f2b3c4d5e", message_id: 310,
    credits: 0, use_count: 4, last_used_date: "2026-12-20T15:02:11.000Z", created_date: "2026-12-18T10:00:00.000Z", updated_date: "2026-12-18T10:00:00.000Z",
};
const VIEW = {
    mode: "explicit", active: true, person: { enabled: true }, company: { enabled: true, can_edit: false },
    chat: { conversation_id: "4f0f0f6e-0d1a-4c55-8a7e-6a1f2b3c4d5e", private: false },
    limits: { max_items: 50, max_chars_per_item: 300, max_chars_in_prompt: 2000 }, count: 1, items: [ITEM],
};
const REASONS = "reason: too_long, sensitive (secrets, passwords, card or identity numbers, e-mails, phones, health) or rules (a blocked word, a competitor or a forbidden topic of the company)";

/** Like an AI piece that is off: 404 with the text of a module that is off while AI.MEMORY.MODE is "off" or the chat is off. */
function memoryGate(req: Request, res: Response, next: NextFunction) {
    if (isMemoryOn()) return next();
    const text = getMessage(ConstMessagesJson.MODULE_DISABLED).split("{module}").join("ai.memory");
    return new HttpAction(res).dynamicErrorMessageDirectly(ConstStatusJson.NOT_FOUND, text);
}

/**
 * Phase 4 (spec 130, d16 to d19), what the AI remembers about me. Every route needs ai.memory and only reaches my memories in this
 * company (a person in two companies has two separate memories); the switch of the company needs ai.knowledge.
 *
 *   GET    /ai/memory?conversation_id=   mine here, the switches and the limits
 *   POST   /ai/memory                    { text, conversation_id?, message_id? } "Remember this"
 *   DELETE /ai/memory                    everything mine here
 *   PUT    /ai/memory/switch             { enabled } I turn it on or off for myself
 *   GET    /ai/memory/company            the switch of the company
 *   PUT    /ai/memory/company            { enabled }
 *   PUT    /ai/memory/chats/:id          { private } "Do not use the memory in this chat"
 *   GET    /ai/memory/answers/:id        what it kept from one answer (the automatic mode)
 *   PUT    /ai/memory/:id                { text }
 *   DELETE /ai/memory/:id                one (also the Undo of the chat)
 */
export default class AIMemoryRoutes extends GenericRoutes {
    constructor() {
        super(new AIMemoryController(), "/ai/memory");
    }

    private handler(req: Request, res: Response, method: string, permission: string = AI_MEMORY_PERMISSION): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).requirePermission(permission).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as AIMemoryController;
        const limit = routeRateLimit("ai_memory", () => config.AI.RATE_LIMIT);

        this.router.get(base, memoryGate, (req: Request, res: Response) => controller().getMemory(this.handler(req, res, "getMemory")));
        this.describe("get", base, {
            summary: "What the AI remembers about me",
            description: "Phase 4: my memories in this company (the newest first), whether the memory works for me (active: I turned it on and the company allows it), "
                + "the switches and the limits. mode: explicit (only what I ask to remember) or automatic (also what the AI proposes after an answer, charged in credits). "
                + "company: null without companies; can_edit says whether I may change it (ai.knowledge). chat: with conversation_id, whether that chat is private. "
                + "source of each one: asked, automatic or edited. 404 while the memory is off (AI.MEMORY.MODE off, or the chat off).",
            errors: [404],
            responseExample: VIEW,
        });

        this.router.post(base, limit, memoryGate, (req: Request, res: Response) => controller().addMemory(this.handler(req, res, "addMemory")));
        this.describe("post", base, {
            summary: "Remember this",
            description: `Phase 4: keeps one short fact for me in this company (source asked), like "Remember this" on a message of the chat. The same fact again is not kept twice. `
                + `400 when it cannot be kept (${REASONS}); 409 when my memory is off (reason memory_off) or full (reason full, AI.MEMORY.MAX_ITEMS).`,
            body: {
                type: "object", required: ["text"],
                properties: {
                    text: { type: "string", maxLength: 1000, description: "At most AI.MEMORY.MAX_CHARS_PER_ITEM characters (300 by default)" },
                    conversation_id: { type: "string", description: "The conversation it came from (optional)" },
                    message_id: { type: "integer", description: "The message it came from (optional)" },
                },
            },
            example: { text: "Prefers the weekly reports as a table", conversation_id: "4f0f0f6e-0d1a-4c55-8a7e-6a1f2b3c4d5e", message_id: 310 },
            errors: [400, 404, 409],
            responseExample: ITEM,
        });

        this.router.delete(base, memoryGate, (req: Request, res: Response) => controller().deleteAll(this.handler(req, res, "deleteAll")));
        this.describe("delete", base, {
            summary: "Forget everything about me",
            description: "Phase 4: deletes every memory of mine in this company (the ones of my other companies stay). It cannot be undone.",
            errors: [404],
            responseExample: { deleted: 7 },
        });

        this.router.put(`${base}/switch`, memoryGate, (req: Request, res: Response) => controller().putSwitch(this.handler(req, res, "putSwitch")));
        this.describe("put", `${base}/switch`, {
            summary: "Turn my memory on or off",
            description: "Phase 4: each person decides (off until they turn it on). Off: nothing is kept nor used; what was kept stays until I delete it.",
            body: { type: "object", required: ["enabled"], properties: { enabled: { type: "boolean" } } },
            example: { enabled: true },
            errors: [400, 404],
            responseExample: { enabled: true },
        });

        this.router.get(`${base}/company`, memoryGate, (req: Request, res: Response) => controller().getCompany(this.handler(req, res, "getCompany", AI_KNOWLEDGE_PERMISSION)));
        this.describe("get", `${base}/company`, {
            summary: "Whether the company lets its people use the memory",
            description: "Phase 4: on by default; each person still turns it on for themselves. 409 without companies (reason no_company).",
            errors: [404, 409],
            responseExample: { mode: "explicit", enabled: true, can_edit: true },
        });

        this.router.put(`${base}/company`, memoryGate, (req: Request, res: Response) => controller().putCompany(this.handler(req, res, "putCompany", AI_KNOWLEDGE_PERMISSION)));
        this.describe("put", `${base}/company`, {
            summary: "Turn the memory on or off for the whole company",
            description: "Phase 4: off, the AI of the company neither keeps nor uses the memories of its people (what they kept stays theirs, until they delete it). "
                + "Audited (ai_memory.company_updated). 409 without companies (reason no_company).",
            body: { type: "object", required: ["enabled"], properties: { enabled: { type: "boolean" } } },
            example: { enabled: false },
            errors: [400, 404, 409],
            responseExample: { mode: "explicit", enabled: false, can_edit: true },
        });

        this.router.put(`${base}/chats/:id`, memoryGate, (req: Request, res: Response) => controller().putChat(this.handler(req, res, "putChat")));
        this.describe("put", `${base}/chats/:id`, {
            summary: "Do not use the memory in this chat",
            description: "Phase 4: a private chat neither uses nor keeps memories. :id is one of my conversations, or the new_conversation_id of one I am about to start. "
                + "404 for a conversation of another person.",
            body: { type: "object", required: ["private"], properties: { private: { type: "boolean" } } },
            example: { private: true },
            errors: [400, 404],
            responseExample: { conversation_id: "4f0f0f6e-0d1a-4c55-8a7e-6a1f2b3c4d5e", private: true },
        });

        this.router.get(`${base}/answers/:id`, memoryGate, (req: Request, res: Response) => controller().getAnswer(this.handler(req, res, "getAnswer")));
        this.describe("get", `${base}/answers/:id`, {
            summary: "What the memory kept from one answer",
            description: "Phase 4: the chat asks it after an answer whose memory.pending is true (automatic mode) until pending is false, to show \"Remembered: …\" with Undo. "
                + "credits: what the automatic call cost. 404 for a message that is not mine.",
            errors: [404],
            responseExample: { message_id: 310, pending: false, credits: 1, saved: [{ id: 12, text: "Prefers the weekly reports as a table", source: "automatic" }] },
        });

        this.router.put(`${base}/:id`, limit, memoryGate, (req: Request, res: Response) => controller().putMemory(this.handler(req, res, "putMemory")));
        this.describe("put", `${base}/:id`, {
            summary: "Change one of my memories",
            description: `Phase 4: its source becomes edited. 400 when it cannot be kept (${REASONS}); 404 for one that is not mine.`,
            body: { type: "object", required: ["text"], properties: { text: { type: "string", maxLength: 1000 } } },
            example: { text: "Prefers the weekly reports as a table, with totals" },
            errors: [400, 404],
            responseExample: { ...ITEM, source: "edited" },
        });

        this.router.delete(`${base}/:id`, memoryGate, (req: Request, res: Response) => controller().deleteMemory(this.handler(req, res, "deleteMemory")));
        this.describe("delete", `${base}/:id`, {
            summary: "Forget one memory",
            description: "Phase 4: one of mine (also the Undo of \"Remembered: …\" in the chat). 404 for one that is not mine.",
            errors: [404],
            responseExample: { id: 12, deleted: true },
        });
    }
}
