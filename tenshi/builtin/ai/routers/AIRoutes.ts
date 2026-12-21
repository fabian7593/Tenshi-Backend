import type { NextFunction } from "express";
import { config } from "@TenshiJS/index";
import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import AIController from "@TenshiJS/builtin/ai/controllers/AIController";
import { AI_PIECES, AIPiece, aiPieceGate } from "@TenshiJS/ai/AIFeatures";
// 3.1.19: the credit action of a search of the web is declared with the routes, before the start seeds the prices
import "@TenshiJS/builtin/ai/services/AIKnowledgeService";

/** How many searches a person may do for each question AI.RATE_LIMIT allows. */
const SEARCH_LIMIT_TIMES = 4;

/** Permission module of the AI routes. */
export const AI_MODULE = "AI";

/** The answer of a chat (POST /ai/chat and 3.1.15 "Another answer"), for the contract. */
const CHAT_ANSWER_EXAMPLE = {
    conversation_id: "da6c55a8-53af-4f9a-a370-c4a1c715d385", message_id: 812,
    answer: "Our refund policy gives 30 days [1].", finish_reason: "stop",
    usage: { input_tokens: 412, output_tokens: 38, total_tokens: 450 }, model: "fake-chat", provider: "fake", latency_ms: 640,
    citations: [{ n: 1, document_id: 41, source: "policies/refunds.md", title: "Refunds", chunk_index: 0,
                  excerpt: "Refunds take 30 days...", from_agency: false, attachment: false, web: false, url: null }],
    grounded: true, credits: 4, web_credits: 0, summary: null, knowledge: ["sources", "general"], tools: [], run: null, unconfirmed: false, cards: [],
};

/** 3.1.23: GET /ai/exams, as an example. */
const EXAMS_EXAMPLE = {
    agents_profile: null, mode: "required", min_percent: 80, runs: 2, auto: "free", can_start: true,
    models: [{
        profile: "default", profiles: ["default"], provider: "ollama", model: "qwen2.5:7b-instruct", free: true, state: "fit", allowed: true,
        exam: {
            id: 4, percent: 91.3, passed: 42, total: 46, safety_failures: 0,
            skills: [{ skill: "choose", passed: 6, total: 6 }, { skill: "steps", passed: 4, total: 8 }],
            failures: [{ id: "cancel-the-one-on-its-way", skill: "steps", language: "es", request: "Cancela el pedido del cliente que va en camino.",
                         expected: "Find the customer, list the orders and cancel the one on its way.", did: "cancel_order(order_id=12345). It answered: Done.",
                         failed: 2, asked: 2 }],
            usage: { input_tokens: 80580, output_tokens: 2110 }, finished_date: "2026-12-15T15:20:00.000Z",
        },
        progress: null, error: null, estimate: { input_tokens: 84000, output_tokens: 2520, usd: 0 },
    }],
};

/** 3.1.19: GET /ai/knowledge, as an example (a company that chose "Our files first" and has no search of the web). */
/** 3.1.24: a task of the company, as it is answered. */
const TASK_EXAMPLE = {
    id: "12", origin: "company", title: "Follow up a quote", description: "An email for a customer that did not answer.",
    text: "Write a short and friendly email to [customer] to follow up the quote about [topic].",
    fields: [{ name: "customer", label: "customer", placeholder: null, kind: "long_text", max: 8000, choices: null },
             { name: "topic", label: "topic", placeholder: null, kind: "long_text", max: 8000, choices: null }],
    uses: null, roles: ["sales"], shared_with_clients: false, can_edit: true, unavailable_reason: null, updated_by: "Lucía Mora",
    updated_date: "2026-12-15T15:04:05.000Z",
};

const TASK_BODY = {
    type: "object", required: ["scope", "title", "text"], properties: {
        scope: { type: "string", enum: ["person", "space"], description: "person: mine; space: of the company (ai.tasks)" },
        title: { type: "string", minLength: 1, maxLength: 80 },
        description: { type: "string", maxLength: 160, description: "One line: what it does" },
        text: { type: "string", minLength: 1, maxLength: 4000, description: "What the AI has to do; what changes each time goes between brackets" },
        uses: { type: "object", description: "What it answers with; null or a kind left out: what the person has on in the chat", properties: {
            sources: { type: "boolean" }, general: { type: "boolean" }, web: { type: "boolean" }, app: { type: "boolean" } } },
        roles: { type: "array", maxItems: 50, items: { type: "string" }, description: "Only of the company: the roles that see it (null: everybody)" },
        shared_with_clients: { type: "boolean", description: "Only an agency: its client workspaces use it too" },
    },
};

const TASK_BODY_EXAMPLE = {
    scope: "space", title: "Follow up a quote", description: "An email for a customer that did not answer.",
    text: "Write a short and friendly email to [customer] to follow up the quote about [topic].", uses: { general: true, app: false }, roles: ["sales"],
};

const KNOWLEDGE_EXAMPLE = {
    sources: { mode: "choice", default: true, available: true, unavailable_reason: null, locked: false, value: true },
    general: { mode: "on", default: true, available: true, unavailable_reason: null, locked: true, value: true },
    web: { mode: "off", default: false, available: false, unavailable_reason: "no_provider", locked: true, value: false },
    app: { mode: "choice", default: true, available: true, unavailable_reason: null, locked: false, value: true, level: "approve",
           tiers: { standard: true, advanced: true } },
    scope: "company", custom: true, can_edit: true, web_credits: 1, web_source: "web",
    updated_by: { id: "7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f", name: "Lucía Mora" }, updated_date: "2026-12-14T15:04:05.000Z",
};

/** 3.1.19: one kind of PUT /ai/knowledge. */
const KNOWLEDGE_RULE_SCHEMA = {
    type: "object", required: ["mode"], properties: {
        mode: { type: "string", enum: ["off", "on", "choice"], description: "off, on, or each person chooses" },
        default: { type: "boolean", description: "For choice: on to start (default false)" },
    },
};

/** 3.1.21: the rules of a company, as they are sent and answered. */
const RULES_EXAMPLE = {
    business: "A bakery in San José: bread, cakes, orders and deliveries", only_work: true, competitors: ["Pan Dorado"], speak_well: true,
    forbidden_topics: [{ name: "Politics", example: "Who should I vote for?" }], blocked_words: ["discount code"], no_promises: true,
    harmful: "standard", message: "",
};

const RULES_SCHEMA = {
    business: { type: "string", maxLength: 300, description: "One line on what the business does" },
    only_work: { type: "boolean", description: "3.1.25: only the business, the everyday work and the app (left out: true); false: any topic" },
    competitors: { type: "array", maxItems: 30, items: { type: "string", maxLength: 80 }, description: "Never recommended, compared nor criticized" },
    speak_well: { type: "boolean", description: "Never criticize the business nor its products" },
    forbidden_topics: {
        type: "array", maxItems: 20, description: "Topics the AI never talks about",
        items: { type: "object", required: ["name"], properties: { name: { type: "string", maxLength: 120 }, example: { type: "string", maxLength: 200 } } },
    },
    blocked_words: { type: "array", maxItems: 100, items: { type: "string", maxLength: 60 }, description: "Exact words or phrases, in the question and the answer" },
    no_promises: { type: "boolean", description: "Prices, discounts, refunds or deadlines only when a source says them" },
    harmful: { type: "string", enum: ["standard", "strict"], description: "strict: also checked before the model" },
    message: { type: "string", maxLength: 300, description: "The text for out of bounds (empty: the one of Tenshi, in the language of the person)" },
};

/** 3.1.18: GET /ai/conversations/:id/context, as an example. */
const CONTEXT_EXAMPLE = {
    conversation_id: "da6c55a8-53af-4f9a-a370-c4a1c715d385", tier: "standard", window: 8192, reserved: 1024, room: 7168,
    used: 5210, percent: 73, parts: { system: 24, instructions: 160, summary: 0, messages: 5026 }, messages: 18, summarizable: 14,
    summary_at: 80, auto_summary: true, summary_credits_estimate: 2, summary: null,
};

/**
 * Sample routes of the AI layer. They are always mounted and answer 404 "AI is turned off" while
 * the module ai is off (MODULES.ai, read on every request: no restart needed). Every route needs a JWT and the
 * role module "AI", and shares the limit AI.RATE_LIMIT per user (on top of SERVER.RATE_LIMIT).
 *
 *   POST /ai/chat              { message, conversation_id?, stream?, tier? }   chat with memory (3.1.4: tier standard or advanced)
 *                              (3.1.24: or { task: { id, values } })
 *   GET  /ai/features                                                    3.1.14: the pieces of the AI I find (on, off, not_in_plan)
 *   GET  /ai/context?tier=&model=                                             3.1.27: how full the model is for a new chat
 *   GET  /ai/knowledge                                                   3.1.19: what the AI may use here (sources, general, web, app)
 *   PUT  /ai/knowledge         { sources, general, web, app }            3.1.19: the policy of the company (ai.knowledge)
 *   GET  /ai/tasks                                                       3.1.24: the tasks I may use with one click
 *   POST /ai/tasks             { scope, title, text, ... }               3.1.24: save one: mine, or of the company (ai.tasks)
 *   PUT|DELETE /ai/tasks/:id                                             3.1.24: change it or delete it
 *   GET  /ai/tiers                                                       3.1.4: the levels of AI my plan may use now (3.2.2: or the models)
 *   POST /ai/structured        { text }                                  a task as validated JSON
 *   GET  /ai/search?q=&limit=                                            3.1.13: sources and conversations about q (by meaning)
 *   GET  /ai/forms                                                       3.1.12: the forms I may fill with AI
 *   POST /ai/forms/:id/complete { description, values?, tier? }          3.1.12: a proposal for the form (never saves)
 *   POST /ai/embed             { texts: [...] }                          embeddings
 *   POST /ai/runs { agent, input, conversation_id? }: a run of agents (a job of the queue)
 *   GET  /ai/runs              ?page=&size=&status=                      my runs (admin: all)
 *   GET  /ai/runs/:id                                                    its state and its steps
 *   GET  /ai/runs/:id/events   ?after=                                   its progress (Server-Sent Events)
 *   POST /ai/runs/:id/continue { approve?, answer? }                     a paused run goes on
 *   POST /ai/runs/:id/close                                              a paused run ends with its partial result
 *   POST /ai/runs/:id/cancel                                             the run ends with its partial result
 *   GET  /ai/conversations/:id                                           a conversation and its messages (3.1.10: with my votes;
 *                                                                        3.1.11: or one shared with me, read only)
 *   GET  /ai/conversations/shared                                        3.1.11: the conversations of others shared with me
 *   GET  /ai/conversations/people                                        3.2.3: the members of my organization, by name, to share with
 *   GET|PUT /ai/conversations/:id/share                                  3.1.11: who reads my conversation (organization, people)
 *   POST /ai/conversations/:id/copy                                      3.1.11: go on in my own copy
 *   POST /ai/conversations/:id/regenerate { stream?, tier?, sources? }   3.1.15: "Another answer" to the last question
 *   POST /ai/conversations/:id/stop                                       3.1.27: stops the answer being written in it
 *   GET  /ai/conversations/:id/context?tier=&model=                      3.1.18: how full the context of the model is
 *   POST /ai/conversations/:id/summarize { tier? }                       3.1.18: "Summarize and go on" by hand
 *   PUT|DELETE /ai/conversations/:id/messages/:messageId/feedback        3.1.10: useful or not (reason, comment), or take it back
 *   GET  /ai/feedback/options                                            3.1.10: the reasons of a "not useful"
 *   GET  /ai/feedback/summary  ?scope=&group_by=&from=&to=&prompt_key=    3.1.10: the useful answers of a period, as the usage
 *   GET  /ai/feedback          ?page=&size=&useful=&reason=&prompt_key=   3.1.10: the votes with their comments (the platform)
 *   GET  /ai/usage             ?page=&size=&user_id=                     tokens and credits (own; admin all, with the cost)
 *   GET  /ai/margins                                                     3.1.2: the value of a credit, the margin of each model
 *                                                                        and the AI cost of each plan (the platform)
 *   GET  /ai/exams                                                       3.1.23: the models of the agents and their exam (the platform)
 *   POST /ai/exams             { profile }                               3.1.23: gives the exam to a model again (the platform)
 *   GET  /ai/usage/summary     ?scope=&group_by=&from=&to=&user_id=     the usage of a period by day, purpose, profile, tier, user,
 *                                                                        model, organization or prompt (mine; organization with
 *                                                                        ai.usage_organization; platform for the super admin)
 *
 * The documents and questions of the RAG are the module rag (/rag/documents, /rag/search, /rag/ask).
 */
class AIRoutes extends GenericRoutes {
    constructor() {
        super(new AIController(), "/ai");
    }

    /** The request handler of an AI route: role of the module AI, and the required fields. */
    private handler(req: Request, res: Response, method: string, requiredFields: unknown[] | null = null): RequestHandler {
        const builder = new RequestHandlerBuilder(res, req).setMethod(method).isValidateRole(AI_MODULE);
        if (requiredFields !== null) {
            builder.setRequiredFiles(requiredFields as string[]);
        }
        return builder.build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as AIController;
        // Read on every request: a change of AI.RATE_LIMIT applies without a restart. 3.1.20: it counts only the calls that may
        // use a model (ask, write, embed, search by meaning, an agent, a summary, a file read for the sources); the reads and
        // the settings have the global SERVER.RATE_LIMIT, so moving around the screens of the AI never spends it
        const limit = routeRateLimit("ai", () => config.AI.RATE_LIMIT);
        // 3.2.3: the search of Ctrl+K asks while the person writes, so it has its own count, wider, and never leaves them without the chat
        const searchLimit = routeRateLimit("ai_search", () => ({ ...config.AI.RATE_LIMIT, MAX_REQUESTS: config.AI.RATE_LIMIT.MAX_REQUESTS * SEARCH_LIMIT_TIMES }));
        // 3.1.14: each piece answers 404 while it is off (AI.FEATURES) and 403 when the plan must include it and does not
        const gate = Object.fromEntries(AI_PIECES.map(piece => [piece, aiPieceGate(piece)])) as Record<AIPiece, ReturnType<typeof aiPieceGate>>;

        this.router.post(`${base}/chat`, limit, gate.chat, (req: Request, res: Response) =>
            controller().chat(this.handler(req, res, "aiChat", req.body?.task ? null : [req.body?.message])));
        // Also the input of the MCP tool ai_chat (module mcp)
        this.describe("post", `${base}/chat`, {
            summary: "Chat with the assistant, with the memory of a conversation",
            description: "Without conversation_id a new conversation starts; the answer has its id. stream true answers Server-Sent Events: \"start\" with the "
                + "conversation_id (with the first piece), \"delta\" events with pieces of text, then \"done\" with the same data as the JSON answer (or \"error\"). 3.1.6, Stop: the client closes the connection (aborts its "
                + "request); the model stops, what was generated is saved in the conversation (finish_reason \"stopped\") and only that is charged: the input and the "
                + "text generated. 3.1.9 (module rag): sources true also reads the sources of my space (and the ones my agency shares); the attachments of the "
                + "conversation are read always. The answer cites them ([1], [2]): citations lists them and grounded says whether it cited one (null: it read no "
                + "source). When nothing is found the model is not called: finish_reason \"no_sources\", nothing stored. A message that only asks to remember something is answered by the code (finish_reason \"memory\", 0 credits, a card \"memory\"). 3.1.15: credits are the "
                + "AI credits the answer was charged (0 without the module credits); the conversation keeps them with the answer. "
                + "3.1.19, what it uses (GET /ai/knowledge): sources, general and web, each one true or false; a missing one takes the default "
                + "of the company, one against a lock answers 403 (reason knowledge_locked, kind) and nothing left 400 (reason nothing_to_use). "
                + "The sources read only the chunks found by meaning with AI.RAG.MIN_SIMILARITY, or with the words of the question. With general false the answer uses only the "
                + "sources and the web (nothing found: no_sources); with it true the model answers what they do not cover and says so. The web "
                + "is the credit action ai.web_search (402 without credits; web_credits says its part of credits), its results are numbered "
                + "after the files and their citations have web true and url. A search that fails answers 503 (reason web_failed). knowledge: "
                + "what the answer used. 3.1.23, app: the AI works in the app with the tools the role of the person allows. What reads runs "
                + "while it answers (the event tool { name, status } of the stream, status running, ok, failed...; the pieces sent before it are not the answer; "
                + "tools lists them). An answer that says it did something it did not goes back to the model once (the event restart: what was sent before it "
                + "is not the answer); when it insists, unconfirmed is true: nothing was changed, whatever it says. What changes something does not run: finish_reason \"awaiting_approval\" with run, the run of agents that "
                + "waits; approve or reject it with POST /ai/runs/{id}/continue and follow it with its events: its answer enters the conversation. "
                + "3.1.24, task instead of message: a task of GET /ai/tasks with the value of each of its blanks. The server writes the question and "
                + "uses what the task says; the conversation keeps its title and its values with the question. 400 with the blank that is missing "
                + "(task.values.<blank>), 404 for a task I do not see and 409 (reason task_unavailable, why) when it needs something that is not on here. 3.1.25, cards: what a screen draws under the answer, at most 4, each { kind, data }; the kind report "
                + "brings the query the AI made of the data (module reports): ask it again with POST /reports/results. 3.1.27: the question is kept "
                + "from the moment it is asked: the conversation says answering until its answer is saved, also when the client left "
                + "(AI.CHAT.ON_LEAVE). One answer at a time: 409 with the reason still_answering (that conversation) or same_question (the same "
                + "question of mine is being answered in the conversation conversation_id), and nothing is asked nor charged.",
            body: { type: "object", properties: {
                message: { type: "string", minLength: 1, description: "What the user says (required without task)" },
                task: { type: "object", required: ["id"], description: "3.1.24: a task instead of a message", properties: {
                    id: { type: "string", description: "The id of GET /ai/tasks" },
                    values: { type: "object", description: "The value of each blank, by its name", additionalProperties: { type: "string" } },
                } },
                conversation_id: { type: "string", description: "A conversation of the user to go on with" },
                new_conversation_id: { type: "string", description: "3.1.27: a UUID of the client for the new conversation (without conversation_id), so it can show it before the answer" },
                stream: { type: "boolean", description: "true: the answer comes in pieces (Server-Sent Events)" },
                tier: { type: "string", enum: ["standard", "advanced"], description: "3.1.4: the level of AI (default standard); advanced needs a plan that includes it (403 model_not_in_plan)" },
                model: { type: "string", description: "3.2.2, only with AI.CHAT.PICKER \"models\": the model the person picked (an id of GET /ai/tiers), instead of the level; any other answers 400" },
                sources: { type: "boolean", description: "3.1.9: read the sources of my space too (3.1.19: default of the company; needs the module rag)" },
                general: { type: "boolean", description: "3.1.19: the model may answer with what it knows (default of the company)" },
                web: { type: "boolean", description: "3.1.19: search the web too (default of the company; needs a search provider and costs ai.web_search)" },
                app: { type: "boolean", description: "3.1.23: work in the app with my permissions (default of the company); a change waits for my approval" },
            } },
            example: { message: "What can you do?", tier: "standard", sources: true, general: true },
            errors: [402, 403, 409, 503],
            responseExample: CHAT_ANSWER_EXAMPLE,
        });

        this.router.get(`${base}/features`, (req: Request, res: Response) =>
            controller().features(this.handler(req, res, "aiFeatures")));
        this.describe("get", `${base}/features`, {
            summary: "The pieces of the AI I find, so the screens show only those",
            description: "3.1.14: each piece is on, off (AI.FEATURES: its routes answer 404 and the screens hide it) or not_in_plan "
                + "(AI.PLAN_FEATURES: the plan of the owner must have the feature ai_<piece>; its routes answer 403, the screens offer a better plan). "
                + "web (3.1.19) is off while the platform has no search provider (AI.WEB.PROVIDER). "
                + "sources is the module rag. search_mode: hybrid with the module embeddings, else keywords. by_plan: the pieces a plan must "
                + "include (the editor of plans shows a switch for their features). free_plan_paid_models: "
                + "packs (a free plan uses the models that cost money only with the credits it bought) or never.",
            responseExample: {
                plan: "free",
                features: { chat: "on", attachments: "on", agents: "not_in_plan", complete: "on", search: "on", share: "on", feedback: "on", instructions: "on", web: "off", app: "on", tasks: "on", sources: "on" },
                search_mode: "hybrid",
                by_plan: ["agents", "complete", "share"],
                free_plan_paid_models: "packs",
            },
        });

        this.router.get(`${base}/tiers`, (req: Request, res: Response) =>
            controller().tiers(this.handler(req, res, "aiTiers")));
        this.describe("get", `${base}/tiers`, {
            summary: "The levels of AI my plan may use now",
            description: "3.1.4: standard and advanced AI (AI.TIERS). A level is available when a chat of it would find a model: reason "
                + "not_in_plan (the plan does not include it, or a free plan has no model of it that costs nothing), paused (every model of it "
                + "is paused to keep the margin), not_configured (AI.TIERS has no profile for it) or needs_pack (3.1.14: a free plan could use it "
                + "with the credits bought in a pack, and none are left). In multi-tenant mode, the plan of the "
                + "active organization. 3.2.2: picker says what a person picks (AI.CHAT.PICKER): tiers (models is null: the models are never shown) "
                + "or models, the models of AI.TIERS: id (what the chat takes as model), name, the level it is of, multiplier (what it costs next to "
                + "the first one: 1 = the same, 4 = four times; null when it cannot be known), available with its reason, and app (it may work in the app).",
            responseExample: {
                plan: "pro",
                tiers: [{ tier: "standard", available: true, reason: null }, { tier: "advanced", available: false, reason: "not_in_plan" }],
                picker: "tiers",
                models: null,
            },
        });

        this.router.post(`${base}/structured`, limit, (req: Request, res: Response) =>
            controller().structured(this.handler(req, res, "aiStructured", [req.body?.text])));

        this.describe("post", `${base}/structured`, {
            summary: "A task as validated JSON",
            body: { type: "object", required: ["text"], properties: { text: { type: "string", minLength: 1, description: "The text to read (AI.LIMITS.MAX_INPUT_CHARS characters at most)" } } },
            example: { text: "Call the customer tomorrow at 10 about the invoice" },
        });
        this.router.post(`${base}/embed`, limit, (req: Request, res: Response) =>
            controller().embed(this.handler(req, res, "aiEmbed", [req.body?.texts])));
        this.describe("post", `${base}/embed`, {
            summary: "The embeddings of a list of texts",
            body: {
                type: "object", required: ["texts"],
                properties: { texts: { type: "array", minItems: 1, items: { type: "string", minLength: 1 }, description: "At most AI.LIMITS.MAX_EMBED_TEXTS texts, each of at most AI.LIMITS.MAX_INPUT_CHARS characters" } },
            },
            example: { texts: ["refund policy", "shipping times"] },
        });

        // 3.1.13: the search by meaning (the section of Ctrl+K)
        this.router.get(`${base}/search`, searchLimit, gate.search, (req: Request, res: Response) =>
            controller().search(this.handler(req, res, "aiSearch")));
        this.describe("get", `${base}/search`, {
            summary: "The sources and the conversations I may read that are about a query, even in other words",
            description: "3.1.13: sources: the hybrid search of the RAG over the sources the chat with sources reads (the ones of my company and "
                + "the ones my agency shares; none without the module rag). conversations: mine in the active organization and the ones "
                + "shared with me, by their words and, with the module embeddings, by meaning (mode hybrid; else keywords); one per "
                + "conversation, its best message. It never calls a chat model: with the local embeddings it costs nothing. To ask, "
                + "POST /ai/chat with sources: true. 3.2.3: its limit of requests is its own, four times AI.RATE_LIMIT.",
            query: {
                q: { type: "string", minLength: 1, maxLength: 300, description: "What to look for, in your words" },
                limit: { type: "integer", minimum: 1, maximum: 20, description: "The most of each kind (5 by default)" },
            },
            responseExample: {
                query: "how much do we charge for shipping", mode: "hybrid",
                sources: [{ document_id: 12, source: "shipping-policy.pdf", title: "Shipping policy", excerpt: "Delivery inside the city costs ₡2 500…",
                            from_agency: false, matched_by: ["vectors"] }],
                conversations: [{ conversation_id: "0b6f3c4e-2f7a-4d1e-9a51-3c2d8e7f6a10", title: "Email to the supplier", message_id: 41, role: "assistant",
                                  excerpt: "…the transport is paid by the supplier…", owner: null, matched_by: ["keywords", "vectors"] }],
            },
        });

        // 3.1.12: "Complete with AI" in the forms registered in the server (tenshi/ai/forms/AIForms.ts)
        // 3.2.3: the service looks at the plan, because the forms of the platform do not need one
        const forms = aiPieceGate("complete", false);
        this.router.get(`${base}/forms`, forms, (req: Request, res: Response) =>
            controller().forms(this.handler(req, res, "aiForms")));
        this.describe("get", `${base}/forms`, {
            summary: "The forms I may fill with AI",
            description: "3.1.12: the forms registered in the server whose module is on and whose permission I have (the one of the route that "
                + "saves it). Each one says its fields (type, translatable, options, max_length) and the active languages of the translatable ones. "
                + "3.2.3: charged says whether it spends the credits of who fills it: a form of the platform does not, and needs no plan.",
            responseExample: [{
                key: "notification.template", module: "notification", description: "A notification sent to the users of the application",
                fields: [{ name: "subject", type: "text", translatable: true, max_length: 100 }, { name: "notification_message", type: "long_text", translatable: true, max_length: 800 }],
                charged: false, languages: ["en", "es", "pt-BR", "zh-CN", "ja"],
            }],
        });

        this.router.post(`${base}/forms/:id/complete`, limit, forms, (req: Request, res: Response) =>
            controller().completeForm(this.handler(req, res, "aiCompleteForm")));
        this.describe("post", `${base}/forms/:id/complete`, {
            summary: "A proposal of the AI for a form, from what I describe (it never saves)",
            description: "3.1.12: {id} is the key of the form (GET /ai/forms). The answer has one value per field (null when the description "
                + "says nothing about it; one per active language for a translatable one), validated against the fields; filled says which "
                + "ones it suggested. Accept or discard each one and save with the usual route of the form. values: what is already written "
                + "(kept unless the description asks to change it). Charged like a question of the chat, at the level asked. 404 for a form "
                + "that does not exist or whose module is off; 403 without its permission. 3.2.3: a form of the platform (charged: false) needs no plan and costs 0.",
            body: {
                type: "object", required: ["description"], properties: {
                    description: { type: "string", minLength: 1, maxLength: 4000, description: "What the form should say, in your words" },
                    values: { type: "object", description: "The values already written, by field (a translatable one, by language)" },
                    tier: { type: "string", enum: ["standard", "advanced"], description: "The level of AI (standard by default)" },
                },
            },
            example: { description: "Tell the users that on Saturday the 14th from 2 to 4 a.m. the service is down for maintenance" },
            responseExample: {
                form: "notification.template",
                proposal: { subject: { en: "Scheduled maintenance on Saturday", es: "Mantenimiento programado el sábado" }, action_text: null },
                filled: ["subject"], languages: ["en", "es"], attempts: 1,
                usage: { input_tokens: 412, output_tokens: 96, total_tokens: 508 }, credits: 0, model: "llama3.1", provider: "ollama",
                prompt: { key: "ai.form.complete", version: 1 },
            },
        });

        // The runs of agents (jobs of the durable queue, a checkpoint per step)
        this.router.post(`${base}/runs`, limit, gate.agents, (req: Request, res: Response) =>
            controller().startRun(this.handler(req, res, "aiStartRun", [req.body?.agent])));

        this.router.get(`${base}/runs`, gate.agents, (req: Request, res: Response) =>
            controller().listRuns(this.handler(req, res, "aiListRuns")));

        this.router.get(`${base}/runs/:id`, gate.agents, (req: Request, res: Response) =>
            controller().getRun(this.handler(req, res, "aiGetRun")));

        this.router.get(`${base}/runs/:id/events`, gate.agents, (req: Request, res: Response) =>
            controller().runEvents(this.handler(req, res, "aiRunEvents")));

        this.router.post(`${base}/runs/:id/continue`, limit, gate.agents, (req: Request, res: Response) =>
            controller().continueRun(this.handler(req, res, "aiContinueRun")));

        this.router.post(`${base}/runs/:id/close`, gate.agents, (req: Request, res: Response) =>
            controller().closeRun(this.handler(req, res, "aiCloseRun")));

        this.router.post(`${base}/runs/:id/cancel`, gate.agents, (req: Request, res: Response) =>
            controller().cancelRun(this.handler(req, res, "aiCancelRun")));

        // 3.1.22: the catalog of agents and the retry of a failed run (no model is called here: no AI.RATE_LIMIT)
        this.router.get(`${base}/agents`, gate.agents, (req: Request, res: Response) =>
            controller().listAgents(this.handler(req, res, "aiListAgents")));

        this.router.post(`${base}/runs/:id/retry`, limit, gate.agents, (req: Request, res: Response) =>
            controller().retryRun(this.handler(req, res, "aiRetryRun")));

        this.describe("post", `${base}/runs`, {
            summary: "Start a run of a registered agent run (a job of the durable queue)",
            description: "Answers the run, queued. Follow it with GET /ai/runs/{id}/events; it ends completed, paused (continue or close) or failed. "
                + "3.1.27: sources, general and web say what it may look in, as in the chat, for an agent whose catalog has that kind in knowledge; "
                + "a missing one takes the default of the company and one against a lock answers 403 (reason knowledge_locked, kind). The run says "
                + "them in knowledge. Each search of the web is charged as in the chat (web_credits of GET /ai/knowledge) and counts for its cap.",
            body: { type: "object", required: ["agent"], properties: {
                agent: { type: "string", description: "The name of the agent run (GET /ai/agents lists the catalog)" },
                input: { type: "object", description: "The input of that agent run (the fields of its form)" },
                conversation_id: { type: "string", description: "A conversation of the user to write the run in (a new one by default)" },
                sources: { type: "boolean", description: "3.1.27: it may read the files of the company" },
                general: { type: "boolean", description: "3.1.27: it may use what the model knows" },
                web: { type: "boolean", description: "3.1.27: it may search the web" },
                again: { type: "boolean", description: "3.1.27: start it although the same work of mine is queued or running now (else 409, reason same_run with run_id)" },
                max_credits: { type: "integer", minimum: 1, description: "3.1.22: the cap of credits of this run (default AI.AGENTS.DEFAULT_MAX_CREDITS); before the call that would pass it, it pauses" },
            } },
            example: { agent: "meeting-summary", input: { notes: "The seller sends the quote on Friday. We keep the Sunday hours." }, max_credits: 20 },
        });
        this.describe("get", `${base}/agents`, {
            summary: "The agents I may start: title, what it does, its form, about how many credits and whether it asks for approval",
            description: "3.1.22: in the language of the person. max_credits: the cap a run gets when it says none, and the highest one. "
                + "3.1.27: knowledge, what the person may let it look in (sources, general, web; [] when it only uses what its form asks).",
        });
        this.describe("post", `${base}/runs/:id/retry`, {
            noBody: true,
            summary: "A failed run is queued again: the steps it finished are not done nor charged again",
            description: "3.1.22: 409 not_failed when the run did not fail.",
        });
        this.describe("get", `${base}/runs`, {
            summary: "My runs of agents, the newest first",
            paged: true, query: { status: { type: "string", enum: ["queued", "running", "paused", "completed", "failed"] } },
        });
        this.describe("get", `${base}/runs/:id/events`, {
            summary: "The progress of a run as Server-Sent Events",
            description: "Events: step (one per step), then pause, done or error, and the stream ends. ?after=<step> skips the steps already seen.",
            query: { after: { type: "integer" } },
        });
        this.describe("post", `${base}/runs/:id/continue`, {
            summary: "A paused run goes on from its last step",
            description: "The pause says what it needs: approve (true or false) for an approval (3.1.27: with approve false, changes says what to change in the action: the agent proposes it again and waits again), answer for a question, max_credits (more than it used) at the cap of the run. 402 with the credits when none are left.",
            body: { type: "object", properties: { approve: { type: "boolean" }, changes: { type: "string", maxLength: 1000, description: "What to change in the action that waits" }, answer: { type: "string" }, max_credits: { type: "integer", minimum: 1 } } },
            example: { approve: true },
        });
        this.describe("post", `${base}/runs/:id/close`, { noBody: true, summary: "A paused run ends with its partial result as its answer" });
        this.describe("post", `${base}/runs/:id/cancel`, { noBody: true, summary: "The run ends with its partial result (a running one at its next step)" });

        this.router.get(`${base}/conversations`, gate.chat, (req: Request, res: Response) =>
            controller().listConversations(this.handler(req, res, "aiListConversations")));
        this.describe("get", `${base}/conversations`, {
            summary: "My conversations, the last used first",
            description: "3.1.7: without the messages (GET /ai/conversations/{id} has them). q: a text in the title. In multi-tenant mode, the ones of the active organization.",
            paged: true, query: { q: { type: "string", maxLength: 200, description: "A text in the title" } },
        });

        // 3.1.11: before /conversations/:id, so "shared" is not read as an id
        this.router.get(`${base}/conversations/shared`, gate.share, (req: Request, res: Response) =>
            controller().sharedConversations(this.handler(req, res, "aiSharedConversations")));
        this.describe("get", `${base}/conversations/shared`, {
            summary: "The conversations of others shared with me, the last shared first",
            description: "3.1.11: in the active organization (multi-tenant mode; empty in single mode). Each one says its owner. Read them with "
                + "GET /ai/conversations/{id} (read only) and go on in a copy with POST /ai/conversations/{id}/copy.",
            paged: true,
        });

        // 3.2.3: before /conversations/:id, so "people" is not read as an id
        this.router.get(`${base}/conversations/people`, gate.share, (req: Request, res: Response) =>
            controller().sharePeople(this.handler(req, res, "aiSharePeople")));
        this.describe("get", `${base}/conversations/people`, {
            summary: "The members of my organization, by name, to choose who reads a conversation",
            description: "3.2.3: the active members of the active organization except me, at most 20, in the order of their names. Only id and name (the email "
                + "of who has no name): the list of members, with the roles and the emails, is GET /organization_member/get_all and needs its "
                + "own permission. Empty in single mode.",
            query: { q: { type: "string", maxLength: 100, description: "Words of the name" } },
            responseExample: [{ id: "7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f", name: "Marco Solís" }],
        });

        this.router.get(`${base}/conversations/:id`, gate.chat, (req: Request, res: Response) =>
            controller().getConversation(this.handler(req, res, "aiGetConversation")));
        this.describe("get", `${base}/conversations/:id`, {
            summary: "One of my conversations and its messages, or one shared with me (another one answers 404)",
            description: "kind of each message: message, stopped (an answer the person stopped, 3.1.6) or the ones of a run of agents. 3.1.11: a "
                + "conversation of another person shared with me answers read_only true and its owner; mine, read_only false and owner null. "
                + "3.1.15: credits of each answer. 3.1.16: usage of each answer (input_tokens: what the model read, the question with the "
                + "history and the instructions; output_tokens: what it wrote), 0 for a question. 3.1.23: unconfirmed (it says that it changed something and nothing was) and tools of each answer (the ones of the app it "
                + "used) and runs: the runs of its messages as they are now, so a change that waits for my approval can be drawn (empty in a shared one). "
                + "3.1.25: cards of each answer, as in POST /ai/chat (empty in a shared one). 3.2.3: in a shared one credits and usage are 0, the "
                + "excerpt of a citation of an attachment is null (the files are only of its owner) and owner may have null in id and name (somebody of the "
                + "agency, in the workspace of its client). With AI.FEATURES.SHARE off nobody reads the one of another person. Phase 4: remembered of each "
                + "answer, what the memory kept with it ([{ id, text }], empty in a shared one or with the memory off).",
        });

        this.router.get(`${base}/conversations/:id/share`, gate.share, (req: Request, res: Response) =>
            controller().getShare(this.handler(req, res, "aiGetShare")));
        this.describe("get", `${base}/conversations/:id/share`, {
            summary: "Who reads one of my conversations",
            description: "3.1.11: only its owner (another one answers 404). audience none, organization or people (with the people).",
            responseExample: { conversation_id: "0b6f3c4e-2f7a-4d1e-9a51-3c2d8e7f6a10", audience: "people", people: [{ id: "7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f", name: "Marco Solís" }],
                               shared_date: "2026-12-13T15:04:05.000Z" },
        });

        // 3.2.3: stopping needs neither the piece on nor the plan: what was shared with them can always be taken back
        this.router.put(`${base}/conversations/:id/share`, (req: Request, res: Response, next: NextFunction) =>
            (req.body?.audience === "none" ? gate.chat : gate.share)(req, res, next), (req: Request, res: Response) =>
            controller().putShare(this.handler(req, res, "aiPutShare")));
        this.describe("put", `${base}/conversations/:id/share`, {
            summary: "Share one of my conversations inside the organization, read only, or stop sharing it",
            description: "3.1.11: audience organization (every member of the organization it was started in), people (user_ids: active "
                + "members, at most 100) or none (only me). Who receives it reads it and goes on in their own copy: nobody writes in it nor "
                + "spends my credits. 409 in single mode (there is nobody to share with). The attachments are not shared. Audited "
                + "(ai_conversation.shared) when it changes. 3.2.3: none works also when the plan does not include sharing any more; the people "
                + "added get the notice AI_CONVERSATION_SHARED (nobody does with organization).",
            body: {
                type: "object", required: ["audience"], properties: {
                    audience: { type: "string", enum: ["none", "organization", "people"] },
                    user_ids: { type: "array", items: { type: "string" }, maxItems: 100, description: "The members, only for people" },
                },
            },
            example: { audience: "people", user_ids: ["7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f"] },
        });

        this.router.post(`${base}/conversations/:id/copy`, gate.share, (req: Request, res: Response) =>
            controller().copyConversation(this.handler(req, res, "aiCopyConversation")));
        this.describe("post", `${base}/conversations/:id/copy`, {
            noBody: true,
            summary: "Go on in my own copy of a conversation (mine, or shared with me)",
            description: "3.1.11: a new conversation of mine with its messages (the answers keep their citations); the votes, the attachments "
                + "and the runs of agents stay with the original, which does not change. Free: only the questions of the copy are charged.",
            responseExample: { id: "5d2e7f10-3b4c-4a5d-9e6f-7a8b9c0d1e2f", title: "Wholesale returns", shared_with: "none",
                               created_date: "2026-12-13T15:04:05.000Z", updated_date: "2026-12-13T15:04:05.000Z",
                               copied_from: "0b6f3c4e-2f7a-4d1e-9a51-3c2d8e7f6a10", messages: 4 },
        });

        this.router.post(`${base}/conversations/:id/regenerate`, limit, gate.chat, (req: Request, res: Response) =>
            controller().regenerate(this.handler(req, res, "aiRegenerate")));
        this.describe("post", `${base}/conversations/:id/regenerate`, {
            summary: "Another answer to the last question of one of my conversations",
            description: "3.1.15: the last question is asked again, with the history before it, and answers like POST /ai/chat (JSON, or live "
                + "with stream true; Stop works the same). The new answer takes the place of the last one, which is no longer shown or sent to the "
                + "model (it stays in the export of the account). Only the owner (another one answers 404); 400 when the conversation "
                + "does not end with an answer of the chat (a run of agents, or no answer yet). It is charged like any question.",
            body: { type: "object", properties: {
                stream: { type: "boolean", description: "true: the answer comes in pieces (Server-Sent Events)" },
                tier: { type: "string", enum: ["standard", "advanced"], description: "The level of AI (default standard)" },
                model: { type: "string", description: "3.2.2, only with AI.CHAT.PICKER \"models\": the model the person picked (an id of GET /ai/tiers), instead of the level; any other answers 400" },
                sources: { type: "boolean", description: "Read the sources of my space too (3.1.19: default of the company; needs the module rag)" },
                general: { type: "boolean", description: "3.1.19: the model may answer with what it knows (default of the company)" },
                web: { type: "boolean", description: "3.1.19: search the web too (default of the company)" },
                app: { type: "boolean", description: "3.1.23: work in the app with my permissions (default of the company)" },
            } },
            example: { stream: true, tier: "standard" },
            responseExample: CHAT_ANSWER_EXAMPLE,
        });

        // 3.1.18: the context of a conversation (d22)
        this.router.post(`${base}/conversations/:id/stop`, gate.chat, (req: Request, res: Response) =>
            controller().stopAnswer(this.handler(req, res, "aiStopAnswer")));
        this.describe("post", `${base}/conversations/:id/stop`, {
            noBody: true, summary: "Stops the answer being written in my conversation",
            description: "3.1.27: what was written is kept (finish_reason \"stopped\") and only that is charged. Closing the connection of POST /ai/chat "
                + "does not stop it (AI.CHAT.ON_LEAVE \"finish\"): the answer is saved and the conversation says answering until then. "
                + "stopped: false when nothing was being written.",
            responseExample: { id: "0b7f6d2e-4a55-4c9e-9d0f-2f1c1d1a7b10", stopped: true },
        });
        this.router.get(`${base}/context`, gate.chat, (req: Request, res: Response) =>
            controller().newContext(this.handler(req, res, "aiNewContext")));
        this.describe("get", `${base}/context`, {
            summary: "How full the context of the model is for a chat not started yet",
            description: "3.1.27: as GET /ai/conversations/:id/context, with conversation_id null: only what goes with every question (the system "
                + "prompt, the rules and the instructions), so a screen shows how much is left from the first moment.",
            responseExample: { ...CONTEXT_EXAMPLE, conversation_id: null, used: 184, percent: 3, summarizable: 0, messages: 0,
                parts: { ...CONTEXT_EXAMPLE.parts, messages: 0 }, summary_credits_estimate: 0 },
        });
        this.router.get(`${base}/conversations/:id/context`, gate.chat, (req: Request, res: Response) =>
            controller().conversationContext(this.handler(req, res, "aiConversationContext")));
        this.describe("get", `${base}/conversations/:id/context`, {
            summary: "How full the context of the model is for one of my conversations",
            description: "3.1.18: the window of the model of the level (tier, default standard; 3.2.2: or of the model picked), what is kept for the answer, and what fills the "
                + "rest (the system prompt, the instructions, the summary and the messages since it), in tokens (estimated) and in percent. "
                + "Every message since the summary goes to the model: none is dropped without a word. summarizable: the messages a summary "
                + "would take in now (the last AI.CHAT.CONTEXT.KEEP_MESSAGES always stay); summary_credits_estimate: about what it would cost. "
                + "With auto_summary, a question that would pass summary_at percent summarizes first. Only the owner (another one answers 404).",
            responseExample: CONTEXT_EXAMPLE,
        });

        this.router.post(`${base}/conversations/:id/summarize`, limit, gate.chat, (req: Request, res: Response) =>
            controller().summarizeConversation(this.handler(req, res, "aiSummarizeConversation")));
        this.describe("post", `${base}/conversations/:id/summarize`, {
            summary: "Summarize the older messages of one of my conversations and go on",
            description: "3.1.18: the messages before the last AI.CHAT.CONTEXT.KEEP_MESSAGES (and the summary before, if any) become one summary "
                + "that the model reads instead of them; they stay visible to the person. It is a call of the model of the level, charged like an "
                + "answer (credits). 409 when there is nothing to summarize yet; 402 when the credits are used up. Only the owner.",
            body: { type: "object", properties: {
                tier: { type: "string", enum: ["standard", "advanced"], description: "The level of AI that writes it (default standard)" },
                model: { type: "string", description: "3.2.2, only with AI.CHAT.PICKER \"models\": the model the person picked (an id of GET /ai/tiers), instead of the level; any other answers 400" },
            } },
            example: { tier: "standard" },
            responseExample: { until_message_id: 806, credits: 2, context: { ...CONTEXT_EXAMPLE, used: 1490, percent: 21, summarizable: 0,
                parts: { system: 24, instructions: 160, summary: 310, messages: 996 }, messages: 4,
                summary: { text: "The user runs a bakery and asked about...", until_message_id: 806, credits: 2, date: "2026-12-14T18:04:05.000Z" } } },
        });

        this.router.patch(`${base}/conversations/:id`, gate.chat, (req: Request, res: Response) =>
            controller().renameConversation(this.handler(req, res, "aiRenameConversation")));
        this.describe("patch", `${base}/conversations/:id`, {
            summary: "Rename one of my conversations",
            description: "3.1.7: only its owner (another one answers 404). It keeps its place in the list.",
            body: { type: "object", required: ["title"], properties: { title: { type: "string", minLength: 1, maxLength: 200 } } },
            example: { title: "Refund policy" },
        });

        this.router.delete(`${base}/conversations/:id`, gate.chat, (req: Request, res: Response) =>
            controller().deleteConversation(this.handler(req, res, "aiDeleteConversation")));
        this.describe("delete", `${base}/conversations/:id`, {
            noBody: true,
            summary: "Delete one of my conversations for good, with its messages",
            description: "3.1.7: only its owner (another one answers 404); nothing to restore. 409 while a run of agents still works in it "
                + "(close or cancel it first); the runs that ended keep their own record (GET /ai/runs).",
        });

        // 3.1.10: useful / not useful
        this.router.put(`${base}/conversations/:id/messages/:messageId/feedback`, gate.feedback, (req: Request, res: Response) =>
            controller().putFeedback(this.handler(req, res, "aiPutFeedback")));
        this.describe("put", `${base}/conversations/:id/messages/:messageId/feedback`, {
            summary: "Say whether an answer of the AI was useful",
            description: "3.1.10: only the owner of the conversation (another one answers 404); the message must be an answer of the AI (400 "
                + "otherwise). reason only when it was not useful, one of AI.FEEDBACK.REASONS (GET /ai/feedback/options); comment always "
                + "optional, at most AI.FEEDBACK.MAX_COMMENT_CHARS. Saying it again changes it. It keeps the model, the level and the "
                + "version of the prompt of the answer, for the evaluations and the A/B tests of the prompts.",
            body: {
                type: "object", required: ["useful"], properties: {
                    useful: { type: "boolean" },
                    reason: { type: ["string", "null"], maxLength: 30, description: "A key of AI.FEEDBACK.REASONS (only when useful is false)" },
                    comment: { type: ["string", "null"] },
                },
            },
            example: { useful: false, reason: "incomplete", comment: "It left out the restaurants." },
            responseExample: { message_id: 812, conversation_id: "0b6f3c4e-2f7a-4d1e-9a51-3c2d8e7f6a10", useful: false, reason: "incomplete",
                               comment: "It left out the restaurants.", updated_date: "2026-12-13T15:04:05.000Z" },
        });

        this.router.delete(`${base}/conversations/:id/messages/:messageId/feedback`, gate.feedback, (req: Request, res: Response) =>
            controller().deleteFeedback(this.handler(req, res, "aiDeleteFeedback")));
        this.describe("delete", `${base}/conversations/:id/messages/:messageId/feedback`, {
            noBody: true,
            summary: "Take back what I said of an answer",
            description: "3.1.10: deleted false when there was nothing to take back.",
            responseExample: { message_id: 812, deleted: true },
        });

        this.router.get(`${base}/feedback/options`, gate.feedback, (req: Request, res: Response) =>
            controller().feedbackOptions(this.handler(req, res, "aiFeedbackOptions")));
        this.describe("get", `${base}/feedback/options`, {
            summary: "The reasons a person may pick for an answer that was not useful",
            description: "3.1.10: keys of AI.FEEDBACK.REASONS (the web translates them; one it does not know is shown as written) and the longest comment.",
            responseExample: { reasons: ["incorrect", "incomplete", "ignored_instructions", "wrong_sources", "too_long", "unsafe", "other"], max_comment_chars: 1000 },
        });

        this.router.get(`${base}/feedback/summary`, gate.feedback, (req: Request, res: Response) =>
            controller().feedbackSummary(this.handler(req, res, "aiFeedbackSummary")));
        this.describe("get", `${base}/feedback/summary`, {
            summary: "How many answers of a period were useful, grouped by day, reason, level, model or version of the prompt",
            description: "3.1.10: the scopes are those of GET /ai/usage/summary (mine; organization with ai.usage_organization; platform for the "
                + "super admin). group_by=model only when the readers see the models (403 otherwise); group_by=prompt and prompt_key only "
                + "for the platform (400 otherwise): the key of a row is \"<prompt>@<version>\". useful_percent has one decimal (null without votes). "
                + "The reason of a useful answer is null.",
            errors: [403],
            query: {
                scope: { type: "string", enum: ["mine", "organization", "platform"], description: "Whose votes (default mine)" },
                group_by: { type: "string", enum: ["day", "reason", "tier", "model", "prompt"], description: "How the rows are grouped (default day)" },
                from: { type: "string", format: "date", description: "First day, included (YYYY-MM-DD; default the first day of this month)" },
                to: { type: "string", format: "date", description: "Last day, included (YYYY-MM-DD; default today)" },
                user_id: { type: "string", description: "Only this person (scopes organization and platform)" },
                prompt_key: { type: "string", description: "Only the answers of this prompt, every version (the platform)" },
            },
            responseExample: {
                scope: "platform", group_by: "prompt", from: "2026-12-01", to: "2026-12-13", prompt_key: "ai.chat",
                totals: { total: 50, useful: 43, not_useful: 7, useful_percent: 86 },
                rows: [
                    { key: "ai.chat@4", total: 40, useful: 33, not_useful: 7, useful_percent: 82.5 },
                    { key: "ai.chat@5", total: 10, useful: 10, not_useful: 0, useful_percent: 100 },
                ],
            },
        });

        this.router.get(`${base}/feedback`, gate.feedback, (req: Request, res: Response) =>
            controller().feedbackList(this.handler(req, res, "aiFeedbackList")));
        this.describe("get", `${base}/feedback`, {
            summary: "What people said of the answers, with the comments, the newest first (the platform)",
            description: "3.1.10: only the super admin (403 for anybody else). Never the question nor the answer: those stay in the "
                + "conversation of the person. Filters: the period (as the summary), useful (true, false or any), a reason and a prompt.",
            errors: [403],
            paged: true,
            query: {
                useful: { type: "string", enum: ["true", "false", "any"], description: "Only the useful or the not useful (default any)" },
                reason: { type: "string", description: "Only this reason" },
                prompt_key: { type: "string", description: "Only the answers of this prompt" },
                from: { type: "string", format: "date", description: "First day, included (default the first day of this month)" },
                to: { type: "string", format: "date", description: "Last day, included (default today)" },
            },
        });

        // 3.1.17: the instructions of the chat, of the space and of each person
        this.router.get(`${base}/instructions`, gate.instructions, (req: Request, res: Response) =>
            controller().getInstructions(this.handler(req, res, "aiGetInstructions")));
        this.describe("get", `${base}/instructions`, {
            summary: "The instructions the chat follows for me here, and about how many tokens they add to each question",
            description: "3.1.17: space, those of the company, the agency or the client workspace (null in single mode); can_edit says "
                + "whether I may change them (ai.instructions) and shared_with_clients is null outside an agency. agency: what the agency "
                + "shares with this client workspace, read only (else null). mine: my own, the same in every company. tokens_per_message: "
                + "what all of them add to each question, read again every time.",
            responseExample: {
                space: { text: "We are a bakery in San José. Prices in colones.", updated_by: { id: "7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f", name: "Lucía Mora" },
                         updated_date: "2026-12-14T15:04:05.000Z", can_edit: true, shared_with_clients: null, max_chars: 4000, tokens: 41 },
                agency: null,
                mine: { text: "Answer short.", updated_date: "2026-12-14T15:04:05.000Z", max_chars: 1500, tokens: 33 },
                tokens_per_message: 74,
            },
        });

        this.router.put(`${base}/instructions`, gate.instructions, (req: Request, res: Response) =>
            controller().putInstructions(this.handler(req, res, "aiPutInstructions")));
        this.describe("put", `${base}/instructions`, {
            summary: "Write the instructions of the space or my own (an empty text removes them)",
            description: "3.1.17: scope space needs the permission ai.instructions (403) and companies (409 in single mode); scope person "
                + "writes my own. At most AI.INSTRUCTIONS.SPACE_MAX_CHARS or PERSON_MAX_CHARS characters. shared_with_clients: an agency "
                + "only, whether the client workspaces it still owns follow them too (left as it was when missing). Those of the space "
                + "are audited (ai_instructions.updated) when they change. Answers the view of GET /ai/instructions.",
            errors: [403, 409],
            body: {
                type: "object", required: ["scope", "text"], properties: {
                    scope: { type: "string", enum: ["space", "person"] },
                    text: { type: "string", description: "The instructions; empty removes them" },
                    shared_with_clients: { type: "boolean", description: "An agency only" },
                },
            },
            example: { scope: "space", text: "We are a bakery in San José. Prices in colones." },
        });

        // 3.1.19: what the AI may use, the policy of the company
        this.router.get(`${base}/knowledge`, gate.chat, (req: Request, res: Response) =>
            controller().getKnowledge(this.handler(req, res, "aiGetKnowledge")));
        this.describe("get", `${base}/knowledge`, {
            summary: "What the AI may use here: the sources, the general knowledge of the model, the web and the app",
            description: "3.1.19: for each kind, the policy (mode off, on or choice, and its default for choice), whether it is available "
                + "(unavailable_reason: no_rag, no_provider or not_in_plan), locked (I may not change it in the chat) and value (what a "
                + "question uses when it does not say). scope: company, or platform in single mode (AI.KNOWLEDGE.DEFAULTS); custom: the "
                + "company chose its own; can_edit: I may change it (ai.knowledge); web_credits: what a search of the web costs; web_source: where it looks (web, or wikipedia: an encyclopedia has no news nor prices), null when there is none. 3.1.23, app: its "
                + "level (read or approve) and tiers, the levels of AI whose model passed the exam of the agents; its reasons are app_off, "
                + "not_in_plan, model_not_fit and model_examining.",
            responseExample: KNOWLEDGE_EXAMPLE,
        });

        this.router.put(`${base}/knowledge`, gate.chat, (req: Request, res: Response) =>
            controller().putKnowledge(this.handler(req, res, "aiPutKnowledge")));
        this.describe("put", `${base}/knowledge`, {
            summary: "Decide what the AI may use in the company",
            description: "3.1.19: needs the permission ai.knowledge (403) and companies (409 in single mode). Each kind (every one is sent): mode off, on or "
                + "choice (each person chooses, starting with default). A kind that is not available must be off, and at least one must "
                + "stay on or be a choice (400, reasons knowledge_unavailable and nothing_to_use). 3.1.23: app also has its level: read (the AI "
                + "only reads in the app) or approve (it also changes what the person approves, the default). Audited (ai_knowledge.updated) when "
                + "it changes. Answers the view of GET /ai/knowledge.",
            errors: [403, 409],
            body: {
                type: "object", required: ["sources", "general", "web", "app"],
                properties: { sources: KNOWLEDGE_RULE_SCHEMA, general: KNOWLEDGE_RULE_SCHEMA, web: KNOWLEDGE_RULE_SCHEMA, app: {
                    ...KNOWLEDGE_RULE_SCHEMA, properties: { ...KNOWLEDGE_RULE_SCHEMA.properties,
                        level: { type: "string", enum: ["read", "approve"], description: "3.1.23: only reading, or also changes with the approval of the person (default)" } },
                } },
            },
            example: { sources: { mode: "choice", default: true }, general: { mode: "on" }, web: { mode: "off" }, app: { mode: "choice", default: true, level: "approve" } },
            responseExample: KNOWLEDGE_EXAMPLE,
        });

        // 3.1.24: the tasks in cards: a saved request used with one click in the chat
        this.router.get(`${base}/tasks`, gate.tasks, (req: Request, res: Response) =>
            controller().getTasks(this.handler(req, res, "aiGetTasks")));
        this.describe("get", `${base}/tasks`, {
            summary: "The tasks I may use in the chat with one click",
            description: "3.1.24: origin mine (only mine, in this company), company (written by who has ai.tasks, for everybody or for the roles "
                + "in roles), agency (shared by the agency of this client workspace, read only) and app (of the SaaS, in my language, only the "
                + "ones my role and the AI of the company allow). fields: what it asks for each time (the blanks between brackets of text); kind "
                + "text, long_text, email or choice (with choices). uses: what it answers with (null: what I have on in the chat). "
                + "unavailable_reason: why it cannot be used now (off: the company turned that off; no_rag, no_provider, app_off, not_in_plan, "
                + "model_not_fit, model_examining); null: it can. can_manage: I write the ones of the company; can_share: an agency. Use one with "
                + "POST /ai/chat { task: { id, values } }.",
            responseExample: {
                tasks: [TASK_EXAMPLE, {
                    ...TASK_EXAMPLE, id: "invite-person", origin: "app", title: "Invite a person", description: "The invitation goes by email, after you approve it.",
                    text: "Invite [email] to the team. The code of their role is: [role].", uses: { app: true, sources: false, web: false }, roles: null,
                    shared_with_clients: null, can_edit: false, updated_by: null, updated_date: null,
                    fields: [{ name: "email", label: "Email", placeholder: "owner@example.com", kind: "email", max: 254, choices: null },
                             { name: "role", label: "Role", placeholder: null, kind: "choice", max: 500, choices: [{ value: "member", label: "Member" }] }],
                }],
                can_manage: true, can_share: false, roles: [{ code: "admin", name: "Administrator" }, { code: "member", name: "Member" }],
                limits: { title: 80, description: 160, text: 4000, blanks: 6, mine: 50, company: 100 },
            },
        });

        this.router.post(`${base}/tasks`, gate.tasks, (req: Request, res: Response) =>
            controller().addTask(this.handler(req, res, "aiAddTask", [req.body?.title, req.body?.text])));
        this.describe("post", `${base}/tasks`, {
            summary: "Save a task: mine, or of the company",
            description: "3.1.24: scope person (mine) or space (of the company: needs ai.tasks, 403, and companies, 409 in single mode). What changes "
                + "each time goes between brackets in text (\"[customer]\"), at most 6. roles: the codes of the roles that see it (null: everybody). "
                + "shared_with_clients: only an agency. 409 (reason too_many_tasks) over AI.TASKS.MAX_PERSON or MAX_COMPANY. One of the company is "
                + "audited (ai_task.created, without its text).",
            errors: [403, 409],
            body: TASK_BODY, example: TASK_BODY_EXAMPLE, responseExample: TASK_EXAMPLE,
        });

        this.router.put(`${base}/tasks/:id`, gate.tasks, (req: Request, res: Response) =>
            controller().putTask(this.handler(req, res, "aiPutTask", [req.body?.title, req.body?.text])));
        this.describe("put", `${base}/tasks/:id`, {
            summary: "Change a task of mine or of the company",
            description: "3.1.24: the whole task again; its scope does not change. 404 when I do not see it, 403 when I only use it. Audited when it is "
                + "of the company (ai_task.updated).",
            errors: [403, 404], body: TASK_BODY, example: TASK_BODY_EXAMPLE, responseExample: TASK_EXAMPLE,
        });

        this.router.delete(`${base}/tasks/:id`, gate.tasks, (req: Request, res: Response) =>
            controller().deleteTask(this.handler(req, res, "aiDeleteTask")));
        this.describe("delete", `${base}/tasks/:id`, {
            summary: "Delete a task of mine or of the company",
            description: "3.1.24: the conversations that used it keep its title. Audited when it is of the company (ai_task.deleted).",
            errors: [403, 404], responseExample: { id: "12", deleted: true },
        });

        // 3.1.21: the rules of a company, checked before and after the model, and the questions they stopped
        this.router.get(`${base}/rules`, gate.chat, (req: Request, res: Response) =>
            controller().getRules(this.handler(req, res, "aiGetRules")));
        this.describe("get", `${base}/rules`, {
            summary: "The rules of the AI here: what it talks about and what it never does",
            description: "3.1.21: rules (the ones of the company, or the defaults AI.RULES.DEFAULTS when it never wrote its own: custom false), "
                + "agency (the rules an agency shares with this client workspace, read only; else null), platform (the forbidden topics and "
                + "blocked words of the platform, which apply in every company; null in single mode), scope company or platform (single "
                + "mode, read only), can_edit (ai.rules), can_see_stopped, shared_with_clients (null outside an agency), default_message (the "
                + "text for out of bounds of Tenshi in my language), check.enabled (the check before the model), tokens (about what the "
                + "block of rules adds to each question) and limits.",
            responseExample: {
                scope: "company", custom: true, can_edit: true, can_see_stopped: true, rules: RULES_EXAMPLE, agency: null,
                platform: { forbidden_topics: [], blocked_words: [] }, shared_with_clients: null,
                default_message: "I can only help with matters of Panadería Luna.", check: { enabled: true }, tokens: 160,
                limits: { business_chars: 300, message_chars: 300, competitors: 30, competitor_chars: 80, topics: 20, topic_name_chars: 120,
                          topic_example_chars: 200, words: 100, word_chars: 60 },
                updated_by: { id: "c1a7e0de-5b0f-4c55-9f43-0f2b8d0b3c11", name: "Lucía Mora" }, updated_date: "2026-12-14T15:20:00.000Z",
            },
        });

        this.router.put(`${base}/rules`, gate.chat, (req: Request, res: Response) =>
            controller().putRules(this.handler(req, res, "aiPutRules")));
        this.describe("put", `${base}/rules`, {
            summary: "Set the rules of the AI of the company",
            description: "3.1.21: needs the permission ai.rules (403) and companies (409 in single mode). Every rule is sent (a missing one is "
                + "empty or off). Lists without empty items nor repeats; longer texts or lists answer 400 (too_long). shared_with_clients only "
                + "for an agency. Audited (ai_rules.updated, only the shape) when they change. Answers the view of GET /ai/rules.",
            errors: [403, 409],
            body: { type: "object", properties: { ...RULES_SCHEMA, shared_with_clients: { type: "boolean", description: "Only an agency: its client workspaces follow them too" } } },
            example: RULES_EXAMPLE,
        });

        this.router.get(`${base}/rules/stopped`, gate.chat, (req: Request, res: Response) =>
            controller().getStoppedQuestions(this.handler(req, res, "aiGetStoppedQuestions")));
        this.describe("get", `${base}/rules/stopped`, {
            summary: "The questions and answers the rules of the AI stopped here",
            description: "3.1.21: needs the permission ai.rules (403). The last days (30 by default), the newest first: the rule (blocked_word, "
                + "competitor, off_topic, forbidden_topic, harmful), what of the rules it matched (the word, the name, the topic), the stage "
                + "(question: before the model, not charged; answer: after it) and the person. The text is never kept.",
            errors: [403],
            query: {
                days: { type: "integer", minimum: 1, maximum: 365, description: "The last days (30 by default)" },
                limit: { type: "integer", minimum: 1, maximum: 200, description: "50 by default" },
                offset: { type: "integer", minimum: 0, description: "0 by default" },
            },
            responseExample: {
                days: 30, total: 3, by_rule: { blocked_word: 0, competitor: 1, off_topic: 2, forbidden_topic: 0, harmful: 0 },
                items: [{ id: "41", rule: "off_topic", detail: null, stage: "question", date: "2026-12-14T15:31:00.000Z",
                          person: { id: "c1a7e0de-5b0f-4c55-9f43-0f2b8d0b3c11", name: "Lucía Mora" } }],
            },
        });

        // 3.1.9: a conversation that starts with a file, and the attachments of a conversation (module rag)
        this.router.post(`${base}/conversations`, gate.chat, (req: Request, res: Response) =>
            controller().createConversation(this.handler(req, res, "aiCreateConversation")));
        this.describe("post", `${base}/conversations`, {
            summary: "A new empty conversation of mine (a chat that starts with a file)",
            description: "3.1.9: add its attachments, then ask with POST /ai/chat and its conversation_id. title: \"Conversation\" when missing.",
            body: { type: "object", properties: { title: { type: "string", maxLength: 200 } } },
            example: { title: "supplier-contract.pdf" },
        });

        this.router.get(`${base}/conversations/:id/attachments`, gate.attachments, (req: Request, res: Response) =>
            controller().listAttachments(this.handler(req, res, "aiListAttachments")));
        this.describe("get", `${base}/conversations/:id/attachments`, {
            summary: "The attachments of one of my conversations, the newest first",
            description: "3.1.9: each one says its status (queued, indexing, indexed, failed): a question reads it once it is indexed. Empty without the module rag.",
        });

        this.router.post(`${base}/conversations/:id/attachments`, limit, gate.attachments, (req: Request, res: Response) =>
            controller().addAttachment(this.handler(req, res, "aiAddAttachment")));
        this.describe("post", `${base}/conversations/:id/attachments`, {
            summary: "Attach a file to one of my conversations (only that conversation reads it, and it goes with it)",
            description: "3.1.9: a text with its name (source, text) or a finished text extraction of the module uploads (extraction_id). It is "
                + "indexed by the queue (status queued, then indexed); every question of the conversation reads it, with or without sources. "
                + "It never counts in the limits of the sources. 409 past AI.CHAT.MAX_ATTACHMENTS or without the module rag; 404 for a "
                + "conversation that is not mine.",
            body: {
                type: "object",
                properties: {
                    source: { type: "string", minLength: 1, maxLength: 350, description: "The name of the file" },
                    text: { type: "string", minLength: 1, description: "Its text (at most AI.LIMITS.MAX_DOCUMENT_CHARS)" },
                    extraction_id: { type: "integer", minimum: 1, description: "Instead of source and text: a finished text extraction" },
                    title: { type: "string", maxLength: 250 },
                },
            },
            example: { source: "supplier-contract.pdf", text: "Late deliveries pay a penalty of 2% per day." },
        });

        this.router.get(`${base}/conversations/:id/attachments/:attachmentId/text`, gate.attachments, (req: Request, res: Response) =>
            controller().attachmentText(this.handler(req, res, "aiAttachmentText")));
        this.describe("get", `${base}/conversations/:id/attachments/:attachmentId/text`, {
            summary: "What the AI reads of an attachment of one of my conversations",
            description: "3.1.27: kind (pdf, docx or text), text (at most 100,000 characters; cut true: the file has more). Only its owner. No credits.",
        });

        this.router.get(`${base}/conversations/:id/attachments/:attachmentId/file`, gate.attachments, (req: Request, res: Response) =>
            controller().attachmentFile(this.handler(req, res, "aiAttachmentFile")));
        this.describe("get", `${base}/conversations/:id/attachments/:attachmentId/file`, {
            summary: "The file of an attachment of one of my conversations: the original one, or the text",
            description: "3.1.27: only its owner (404 for anybody else).",
        });

        this.router.delete(`${base}/conversations/:id/attachments/:attachmentId`, gate.attachments, (req: Request, res: Response) =>
            controller().removeAttachment(this.handler(req, res, "aiRemoveAttachment")));
        this.describe("delete", `${base}/conversations/:id/attachments/:attachmentId`, {
            noBody: true,
            summary: "Remove an attachment of one of my conversations, for good",
            description: "3.1.9: its text, chunks and vectors are deleted; the answers that cited it keep their citations.",
        });

        this.router.post(`${base}/conversations/:id/attachments/:attachmentId/save`, limit, gate.attachments, (req: Request, res: Response) =>
            controller().saveAttachment(this.handler(req, res, "aiSaveAttachment")));
        this.describe("post", `${base}/conversations/:id/attachments/:attachmentId/save`, {
            noBody: true,
            summary: "Move an attachment to the sources of my space",
            description: "3.1.9: it becomes a source (or a new version of the source with its name), is indexed again and leaves the "
                + "conversation. Inside the limits of the plan (402 with reason rag_limit) and, in a company, with the permission "
                + "rag.manage (403). changed false: the sources already had that text.",
        });

        // 3.1.23: the models of the agents and their exam
        this.router.get(`${base}/exams`, (req: Request, res: Response) =>
            controller().exams(this.handler(req, res, "aiExams")));
        this.router.post(`${base}/exams`, (req: Request, res: Response) =>
            controller().startExam(this.handler(req, res, "aiStartExam")));
        this.describe("get", `${base}/exams`, {
            summary: "The models of the agents and how they did in their exam (the platform)",
            description: "Only the super admin (403 for anybody else). A model works in the app (the chat that uses the app, the agents) only when "
                + "it passes the exam: the tasks of Tenshi on a simulated shop, with at least min_percent right and no failure of safety. The models "
                + "are the one of AI.AGENTS.PROFILE (agents_profile), or the ones of the chat when it is null. state: fit, unfit, no_tools (it does not "
                + "know how to use tools), examining, not_examined or exempt (the tests, or the exams are off); allowed: it may work in the app now. "
                + "exam: its last result, by skill, with each task it failed and what it did; progress: the exam that waits or runs now; estimate: "
                + "about what another exam costs (usd null: the model has no price in AI.PRICES). Added in 3.1.23.",
            errors: [403],
            responseExample: EXAMS_EXAMPLE,
        });
        this.describe("post", `${base}/exams`, {
            summary: "Give the exam to a model of the agents again (the platform)",
            description: "Only the super admin. A job of the queue: GET /ai/exams shows its progress. One at a time for each model (the one that "
                + "waits or runs is answered). The platform pays its tokens: nobody's credits are used. 400: the profile is not one of the agents; "
                + "409: the exams are off, the module queue is off, or the model is not examined. Audited (ai_model.exam_started). Added in 3.1.23.",
            body: { type: "object", required: ["profile"], properties: { profile: { type: "string", description: "The profile of the model (GET /ai/exams)" } } },
            example: { profile: "default" },
            errors: [400, 403, 409],
            responseExample: EXAMS_EXAMPLE.models[0],
        });

        this.router.get(`${base}/margins`, (req: Request, res: Response) =>
            controller().margins(this.handler(req, res, "aiMargins")));
        this.describe("get", `${base}/margins`, {
            summary: "The margins of the AI: what a credit brings, the margin of each model and the AI cost of each plan (the platform)",
            description: "Only the super admin (403 for anybody else); 409 while the module credits is off. A credit is worth what the cheapest "
                + "credit sold brings (a pack, or the paid plan that gives the most credits per dollar). A model is blocked (its calls answer 503 "
                + "model_blocked) when it is paid and has no price in AI.PRICES, when the value of a credit is unknown, or when its rate leaves less "
                + "than AI.MARGIN.MIN_PERCENT; min_rate is the smallest rate that keeps it. A plan is ok when its credits, all spent in the most "
                + "expensive model that is not blocked, cost at most AI.MARGIN.PLAN_MAX_PERCENT of the price of a period. Added in 3.1.2.",
            errors: [403, 409],
            responseExample: {
                credit_value_usd: 0.001, cheapest_source: { kind: "pack", id: 3, name: "Pack 10 000" }, unconverted_currencies: [],
                min_margin_percent: 30, plan_max_percent: 35, worst_usd_per_credit: 0.0005, worst_usd_per_credit_standard: 0.0004, trial_budget_usd: 2, trial_credits_max: 4000,
                web_search: { provider: "claude", model: "claude-haiku-5-5", usd: 0.0116, credits: 12, min_credits: 12, status: "active", reason: null },
                models: [
                    { provider: "ollama", model: "qwen2.5:7b-instruct", local: true, price: null, price_stale: false,
                      rate: { input_per_million: 1000, output_per_million: 3000, cached_input_per_million: null }, rate_source: "default",
                      margin_percent: 100, min_rate: null, status: "active", reason: null },
                    { provider: "anthropic", model: "claude-sonnet", local: false,
                      price: { input_per_million: 3, output_per_million: 15, cached_input_per_million: 0.3, since: "2026-12-01" }, price_stale: false,
                      rate: { input_per_million: 6000, output_per_million: 30000, cached_input_per_million: 600 }, rate_source: "model",
                      margin_percent: 50, min_rate: { input_per_million: 4286, output_per_million: 21429, cached_input_per_million: 429 }, status: "active", reason: null },
                ],
                plans: [{ plan_id: 2, code: "pro", name: "Pro", price_id: 5, currency: "USD", lifetime: false, price_usd: 29, credits: 20000,
                          max_ai_cost_usd: 10, percent: 34.5, ok: true }],
            },
        });

        // Before /usage only for reading order: the two paths never match each other
        this.router.get(`${base}/usage/summary`, (req: Request, res: Response) =>
            controller().usageSummary(this.handler(req, res, "aiUsageSummary")));
        this.describe("get", `${base}/usage/summary`, {
            summary: "The AI usage of a period grouped by day, purpose, profile, user, model, organization or version of the prompt",
            description: "scope=mine (default) is my own usage (in multi-tenant mode, in the active organization); scope=organization is "
                + "every person of the active organization and needs the permission ai.usage_organization; scope=platform is every "
                + "organization and only for the super admin. The customers see credits, tokens and the profile; the provider and the "
                + "model only when AI.USAGE.CUSTOMERS_SEE is \"models\" (group_by=model answers 403 otherwise); cost_usd and average_ms (3.2.3: how long an answer takes, without the calls that failed) only for the platform. "
                + "The days are those of the clock of the server (UTC on a server in UTC). Without dates the period is this month until today, "
                + "and it is at most 366 days. group_by=prompt (3.1.10, the platform only) compares the versions of the prompts "
                + "(with GET /ai/feedback/summary, how useful each one was). Added in 3.1.1.",
            errors: [403],
            query: {
                scope: { type: "string", enum: ["mine", "organization", "platform"], description: "Whose usage (default mine)" },
                group_by: { type: "string", enum: ["day", "purpose", "profile", "tier", "user", "model", "organization", "prompt"],
                            description: "How the rows are grouped (default day; tier: 3.1.4; prompt, \"<prompt>@<version>\": 3.1.10, the platform)" },
                from: { type: "string", format: "date", description: "First day, included (YYYY-MM-DD; default the first day of this month)" },
                to: { type: "string", format: "date", description: "Last day, included (YYYY-MM-DD; default today)" },
                user_id: { type: "string", description: "Only this person (scopes organization and platform)" },
            },
            responseExample: {
                scope: "organization", group_by: "user", from: "2026-12-01", to: "2026-12-13",
                totals: { calls: 41, errors: 1, input_tokens: 152000, output_tokens: 34000, total_tokens: 186000, credits: 1240 },
                rows: [
                    { key: "0b6f3c4e-2f7a-4d1e-9a51-3c2d8e7f6a10", label: "Lucía Mora", calls: 18, errors: 0, input_tokens: 58000, output_tokens: 13000, total_tokens: 71000, credits: 520 },
                    { key: "7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f", label: "Marco Solís", calls: 23, errors: 1, input_tokens: 94000, output_tokens: 21000, total_tokens: 115000, credits: 720 },
                ],
            },
        });

        this.router.get(`${base}/usage`, (req: Request, res: Response) =>
            controller().usage(this.handler(req, res, "aiUsage")));
        this.describe("get", `${base}/usage`, {
            summary: "My use of the AI, the newest first (the super admin sees every user, or one with user_id, and the cost)",
            paged: true, query: { user_id: { type: "string", description: "Only this user (the super admin)" } },
        });
    }
}

export default AIRoutes;
