import { RequestHandler } from "@TenshiJS/modules/index";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { EmbeddingModel } from "@TenshiJS/entity/EmbeddingModel";
import { ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { embeddingIndex } from "@TenshiJS/embeddings/EmbeddingIndex";
import { embeddingsWarnings } from "@TenshiJS/embeddings/EmbeddingsSettings";
import { EmbeddingsError } from "@TenshiJS/embeddings/EmbeddingTypes";
import { recordAudit } from "@TenshiJS/audit/AuditRecorder";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { embeddingModelToResponse, embeddingsStatusToResponse } from "@TenshiJS/builtin/embeddings/dtos/EmbeddingsDTO";

/*
    The admin of the embeddings (see EmbeddingsRoutes.ts): which model is active, the progress of its
    re-indexing, and a way to start one again. Starting a re-indexing is audited (embeddings.reindex_started).
*/
export default class EmbeddingsController extends ActionController {

    constructor() {
        super(EmbeddingModel);
    }

    /** GET /embeddings/status (it also notices a model changed while no process was listening) */
    async status(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            await embeddingIndex().syncActiveModel();
            const warning = embeddingsWarnings(ConfigManager.getInstance().getConfig())[0] ?? null;
            return httpExec.successAction(embeddingsStatusToResponse(await embeddingIndex().status(), warning), ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    /** POST /embeddings/reindex: embeds again everything that has no vector of the active model (409 while one runs) */
    async reindex(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const started = await embeddingIndex().startReindex();
            if (started === null) {
                return httpExec.dynamicError(ConstStatusJson.CONFLICT, ConstMessagesJson.EMBEDDINGS_REINDEX_RUNNING);
            }
            await recordAudit({
                action: "embeddings.reindex_started", entity: "embedding_model", entityId: String(started.id),
                changes: { model: started.model, generation: started.generation }, context: eventContextOf(reqHandler.getResponse()),
            });
            return httpExec.successAction(embeddingModelToResponse(started), ConstMessagesJson.EMBEDDINGS_REINDEX_STARTED);
        });
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        if (error instanceof EmbeddingsError) {
            // The model or its packages are missing, or a wrong setting: the message says what to change
            return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.SERVICE_UNAVAILABLE, error.message);
        }
        return httpExec.generalError(error, reqHandler.getMethod(), this.getControllerName());
    }
}
