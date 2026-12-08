import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import EmbeddingsController from "@TenshiJS/builtin/embeddings/controllers/EmbeddingsController";

/** Who sees the state of the embeddings, and who starts a re-indexing (the admin gets them). */
export const EMBEDDINGS_READ_PERMISSION = "embeddings.read";
export const EMBEDDINGS_REINDEX_PERMISSION = "embeddings.reindex";

/**
 * The admin of the embeddings:
 *
 *   GET  /embeddings/status    the active model, whether the texts leave the server, the progress of its re-indexing (embeddings.read)
 *   POST /embeddings/reindex   embeds again what has no vector of the active model (embeddings.reindex, audited; 409 while one runs)
 */
class EmbeddingsRoutes extends GenericRoutes {
    constructor() {
        super(new EmbeddingsController(), "/embeddings");
    }

    private handler(req: Request, res: Response, method: string, permission: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).requirePermission(permission).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as EmbeddingsController;

        this.router.get(`${base}/status`, (req: Request, res: Response) =>
            controller().status(this.handler(req, res, "getEmbeddingsStatus", EMBEDDINGS_READ_PERMISSION)));
        this.router.post(`${base}/reindex`, (req: Request, res: Response) =>
            controller().reindex(this.handler(req, res, "reindexEmbeddings", EMBEDDINGS_REINDEX_PERMISSION)));

        this.describe("get", `${base}/status`, {
            summary: "The active model of the embeddings and the progress of its re-indexing",
            description: "sends_text_outside is true with the provider \"ai\" (every text goes to that provider and spends tokens).",
        });
        this.describe("post", `${base}/reindex`, {
            noBody: true,
            summary: "Embed again everything that has no vector of the active model (a job of the queue)",
            description: "409 while a re-indexing runs. A change of the model in EMBEDDINGS starts one by itself.",
        });
    }
}

export default EmbeddingsRoutes;
