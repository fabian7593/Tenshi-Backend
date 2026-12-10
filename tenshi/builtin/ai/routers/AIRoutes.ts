import { config } from "@TenshiJS/index";
import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import AIController from "@TenshiJS/builtin/ai/controllers/AIController";

/** Permission module of the AI routes. */
export const AI_MODULE = "AI";

/**
 * Sample routes of the AI layer. They are always mounted and answer 404 "AI is turned off" while
 * the module ai is off (MODULES.ai, read on every request: no restart needed). Every route needs a JWT and the
 * role module "AI", and shares the limit AI.RATE_LIMIT per user (on top of SERVER.RATE_LIMIT).
 *
 *   POST /ai/chat              { message, conversation_id?, stream? }   chat with memory
 *   POST /ai/structured        { text }                                  a task as validated JSON
 *   POST /ai/embed             { texts: [...] }                          embeddings
 *   POST /ai/runs { agent, input, conversation_id? }: a run of agents (a job of the queue)
 *   GET  /ai/runs              ?page=&size=&status=                      my runs (admin: all)
 *   GET  /ai/runs/:id                                                    its state and its steps
 *   GET  /ai/runs/:id/events   ?after=                                   its progress (Server-Sent Events)
 *   POST /ai/runs/:id/continue { approve?, answer? }                     a paused run goes on
 *   POST /ai/runs/:id/close                                              a paused run ends with its partial result
 *   POST /ai/runs/:id/cancel                                             the run ends with its partial result
 *   GET  /ai/conversations/:id                                           a conversation and its messages
 *   GET  /ai/usage             ?page=&size=&user_id=                     tokens and cost (own; admin all)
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
        // Read on every request: a change of AI.RATE_LIMIT applies without a restart
        const limit = routeRateLimit("ai", () => config.AI.RATE_LIMIT);

        this.router.post(`${base}/chat`, limit, (req: Request, res: Response) =>
            controller().chat(this.handler(req, res, "aiChat", [req.body?.message])));
        // Also the input of the MCP tool ai_chat (module mcp)
        this.describe("post", `${base}/chat`, {
            summary: "Chat with the assistant, with the memory of a conversation",
            description: "Without conversation_id a new conversation starts; the answer has its id. stream true answers Server-Sent Events.",
            body: { type: "object", required: ["message"], properties: {
                message: { type: "string", minLength: 1, description: "What the user says" },
                conversation_id: { type: "string", description: "A conversation of the user to go on with" },
                stream: { type: "boolean", description: "true: the answer comes in pieces (Server-Sent Events)" },
            } },
            example: { message: "What can you do?" },
        });

        this.router.post(`${base}/structured`, limit, (req: Request, res: Response) =>
            controller().structured(this.handler(req, res, "aiStructured", [req.body?.text])));

        this.describe("post", `${base}/structured`, {
            summary: "A task as validated JSON",
            body: { type: "object", required: ["text"], properties: { text: { type: "string", minLength: 1, description: "The text to read (AI.LIMITS.MAX_INPUT_CHARS characters at most)" } } },
            example: { text: "Call Ana tomorrow at 10 about the invoice" },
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

        // The runs of agents (jobs of the durable queue, a checkpoint per step)
        this.router.post(`${base}/runs`, limit, (req: Request, res: Response) =>
            controller().startRun(this.handler(req, res, "aiStartRun", [req.body?.agent])));

        this.router.get(`${base}/runs`, limit, (req: Request, res: Response) =>
            controller().listRuns(this.handler(req, res, "aiListRuns")));

        this.router.get(`${base}/runs/:id`, limit, (req: Request, res: Response) =>
            controller().getRun(this.handler(req, res, "aiGetRun")));

        this.router.get(`${base}/runs/:id/events`, limit, (req: Request, res: Response) =>
            controller().runEvents(this.handler(req, res, "aiRunEvents")));

        this.router.post(`${base}/runs/:id/continue`, limit, (req: Request, res: Response) =>
            controller().continueRun(this.handler(req, res, "aiContinueRun")));

        this.router.post(`${base}/runs/:id/close`, limit, (req: Request, res: Response) =>
            controller().closeRun(this.handler(req, res, "aiCloseRun")));

        this.router.post(`${base}/runs/:id/cancel`, limit, (req: Request, res: Response) =>
            controller().cancelRun(this.handler(req, res, "aiCancelRun")));

        this.describe("post", `${base}/runs`, {
            summary: "Start a run of a registered agent run (a job of the durable queue)",
            description: "Answers the run, queued. Follow it with GET /ai/runs/{id}/events; it ends completed, paused (continue or close) or failed.",
            body: { type: "object", required: ["agent"], properties: {
                agent: { type: "string", description: "The name of the agent run (draft-verify-refine in the sample)" },
                input: { type: "object", description: "The input of that agent run" },
                conversation_id: { type: "string", description: "A conversation of the user to write the run in (a new one by default)" },
            } },
            example: { agent: "draft-verify-refine", input: { text: "Our refund policy: refunds take 30 days.", max_words: 20, keywords: ["refund"] } },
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
            description: "The pause says what it needs: approve (true or false) for an approval, answer for a question. 402 with the credits when none are left.",
            body: { type: "object", properties: { approve: { type: "boolean" }, answer: { type: "string" } } },
            example: { approve: true },
        });
        this.describe("post", `${base}/runs/:id/close`, { noBody: true, summary: "A paused run ends with its partial result as its answer" });
        this.describe("post", `${base}/runs/:id/cancel`, { noBody: true, summary: "The run ends with its partial result (a running one at its next step)" });

        this.router.get(`${base}/conversations/:id`, limit, (req: Request, res: Response) =>
            controller().getConversation(this.handler(req, res, "aiGetConversation")));
        this.describe("get", `${base}/conversations/:id`, { summary: "One of my conversations and its messages (another one answers 404)" });

        this.router.get(`${base}/usage`, limit, (req: Request, res: Response) =>
            controller().usage(this.handler(req, res, "aiUsage")));
        this.describe("get", `${base}/usage`, {
            summary: "My use of the AI, the newest first (the super admin sees every user, or one with user_id)",
            paged: true, query: { user_id: { type: "string", description: "Only this user (the super admin)" } },
        });
    }
}

export default AIRoutes;
