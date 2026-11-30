import { config } from "@TenshiJS/index";
import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import RagController from "@TenshiJS/builtin/rag/controllers/RagController";

/** Permission module of the routes of the RAG: rag.create, rag.get_all, rag.get_by_id, rag.delete. */
export const RAG_MODULE = "RAG";

/**
 * Retrieval-augmented generation (module rag,; made with the generator of automation/, then
 * adapted: the documents are indexed by a job of the queue, there is no edit nor bulk route). Every
 * route needs a JWT and the role module RAG, and shares the limit AI.RATE_LIMIT per user.
 *
 *   POST   /rag/documents       { source, text, collection?, title? } or { extraction_id, collection?, title? }   (rag.create)
 *   GET    /rag/documents       ?collection=&status=&page=&size=   my documents (admin: the ones of the organization)   (rag.get_all)
 *   GET    /rag/documents/:id   its state: queued, indexing, indexed or failed                                    (rag.get_by_id)
 *   DELETE /rag/documents/:id   it leaves the searches                                                            (rag.delete)
 *   POST   /rag/search          { query, collection?, k? }      the chunks found (keywords, or hybrid with embeddings)  (rag.get_all)
 *   POST   /rag/ask             { question, collection?, k? }   an answer with its citations (it calls a model)     (rag.create)
 */
class RagRoutes extends GenericRoutes {
    constructor() {
        super(new RagController(), "/rag");
    }

    /** The request handler of a route: role of the module RAG, and the required fields. */
    private handler(req: Request, res: Response, method: string, requiredFields: unknown[] | null = null): RequestHandler {
        const builder = new RequestHandlerBuilder(res, req).setMethod(method).isValidateRole(RAG_MODULE);
        if (requiredFields !== null) {
            builder.setRequiredFiles(requiredFields as string[]);
        }
        return builder.build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as RagController;
        // Read on every request: a change of AI.RATE_LIMIT applies without a restart
        const limit = routeRateLimit("rag", () => config.AI.RATE_LIMIT);

        this.router.post(`${base}/documents`, limit, (req: Request, res: Response) =>
            controller().ingest(this.handler(req, res, "ingestRagDocument")));
        this.router.get(`${base}/documents`, limit, (req: Request, res: Response) =>
            controller().list(this.handler(req, res, "getRagDocuments")));
        this.router.get(`${base}/documents/:id`, limit, (req: Request, res: Response) =>
            controller().get(this.handler(req, res, "getRagDocument")));
        this.router.delete(`${base}/documents/:id`, limit, (req: Request, res: Response) =>
            controller().remove(this.handler(req, res, "deleteRagDocument")));
        this.router.post(`${base}/search`, limit, (req: Request, res: Response) =>
            controller().search(this.handler(req, res, "searchRag", [req.body?.query])));
        this.router.post(`${base}/ask`, limit, (req: Request, res: Response) =>
            controller().ask(this.handler(req, res, "askRag", [req.body?.question])));

        const collection = { type: "string", description: "A group of documents (letters, digits, . - _); default \"default\"" };
        const k = { type: "integer", minimum: 1, maximum: 20, description: "How many chunks (default AI.RAG.TOP_K)" };
        this.describe("post", `${base}/documents`, {
            summary: "Save a document of the RAG and queue its indexing",
            description: "Send source + text, or extraction_id (a finished text extraction of POST /extractions). The same text again does nothing; " +
                "a new text for the same source is indexed again. GET /rag/documents/{id} says when it is indexed.",
            body: { type: "object", properties: {
                source: { type: "string", description: "Where the text comes from (a file name, a URL): shown in the citations" },
                text: { type: "string" },
                extraction_id: { type: "integer" },
                collection, title: { type: "string" },
            } },
            example: { source: "refund-policy.md", text: "Refunds are accepted within 30 days of the purchase.", collection: "manuals" },
        });
        this.describe("get", `${base}/documents`, {
            summary: "My documents of the RAG, the newest first",
            query: { collection: { type: "string" }, status: { type: "string", enum: ["queued", "indexing", "indexed", "failed"] }, page: { type: "integer" }, size: { type: "integer" } },
        });
        this.describe("post", `${base}/search`, {
            summary: "The chunks of my documents most related to a query (no model answers)",
            description: "mode \"keywords\" (FULLTEXT) without the module embeddings; \"hybrid\" (vectors + keywords, Reciprocal Rank Fusion) with it.",
            body: { type: "object", required: ["query"], properties: { query: { type: "string" }, collection, k } },
            example: { query: "How many days do I have to ask for a refund?", collection: "manuals" },
        });
        this.describe("post", `${base}/ask`, {
            summary: "An answer from my documents, with its citations [n] checked by the code",
            description: "When nothing is found the model is not called. grounded is true only when the answer cites a source.",
            body: { type: "object", required: ["question"], properties: { question: { type: "string" }, collection, k } },
            example: { question: "How many days do I have to ask for a refund?", collection: "manuals" },
        });
    }
}

export default RagRoutes;
