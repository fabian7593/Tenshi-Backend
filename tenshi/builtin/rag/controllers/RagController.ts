import { RequestHandler } from "@TenshiJS/modules/index";
import { config } from "@TenshiJS/index";
import ActionController, { RequestViewer } from "@TenshiJS/generics/Controller/ActionController";
import { RagDocument, RagDocumentStatus } from "@TenshiJS/entity/RagDocument";
import { ConstFunctions, ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { idParam, pageOf, paginationOf, textQuery } from "@TenshiJS/helpers/RequestParams";
import { recordAudit } from "@TenshiJS/audit/AuditRecorder";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { ragService } from "@TenshiJS/ai/rag/RagService";
import { RAG_RULES } from "@TenshiJS/builtin/rag/utils/RagErrorRules";
import {
    answerToResponse, collectionOf, documentToResponse, hitToResponse, RAG_DOCUMENT_STATES, readDocumentInput, readQueryInput,
} from "@TenshiJS/builtin/rag/dtos/RagDTO";

/** The status of the answer of each refusal of the RAG. */
/**
 * Whose documents a request lists, reads and deletes: everybody their own; the super admin and the admin
 * role the ones of their organization (all of them in single mode). Searches and questions always read
 * the documents of the user: an admin does not search inside the documents of others.
 */
function ownerFilterOf(viewer: RequestViewer): string | null {
    return viewer.isAdmin || viewer.role === config.ROLES.ADMIN_ROLE ? null : viewer.userId;
}

/*
    The documents, searches and questions of the RAG (see RagRoutes.ts). A document is indexed by a job
    of the queue: its answer says "queued", and GET /rag/documents/:id says when it is "indexed".
*/
export default class RagController extends ActionController {

    constructor() {
        super(RagDocument);
    }

    /** POST /rag/documents { source, text } | { extraction_id }, collection?, title? */
    async ingest(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ viewer, httpExec }) => {
            const input = readDocumentInput(reqHandler.getRequest().body, config.AI);
            const scope = { ownerId: viewer.userId, collection: input.collection };
            const result = input.extractionId !== null
                ? await ragService().ingestExtraction(scope, viewer.userId, input.extractionId, input.title)
                : await ragService().ingest({ scope, source: input.source!, text: input.text!, title: input.title });
            if (result.changed) {
                await recordAudit({
                    action: "rag_document.ingested", entity: "rag_document", entityId: String(result.document.id),
                    changes: { source: result.document.source, collection: result.document.collection, revision: result.document.revision,
                               char_count: result.document.char_count },
                    context: eventContextOf(reqHandler.getResponse()),
                });
            }
            return httpExec.successAction(documentToResponse(result.document),
                result.changed ? ConstMessagesJson.RAG_DOCUMENT_QUEUED : ConstMessagesJson.RAG_DOCUMENT_UNCHANGED);
        });
    }

    /** GET /rag/documents?collection=&status=&page=&size= */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ viewer, httpExec }) => {
            const request = reqHandler.getRequest();
            const { page, size } = pageOf(request);
            const status = textQuery(request.query.status, 20);
            if (status !== null && !RAG_DOCUMENT_STATES.includes(status as RagDocumentStatus)) {
                return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.VALIDATIONS, `status must be one of: ${RAG_DOCUMENT_STATES.join(", ")}`);
            }
            const collection = request.query.collection === undefined ? null : collectionOf(request.query.collection);
            const { rows, total } = await ragService().list(ownerFilterOf(viewer), { collection, status: status as RagDocumentStatus | null }, page, size);
            return httpExec.successAction(rows.map(documentToResponse), ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        });
    }

    /** GET /rag/documents/:id: its state (queued, indexing, indexed, failed) and its chunks */
    async get(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ viewer, httpExec }) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            return httpExec.successAction(documentToResponse(await ragService().get(ownerFilterOf(viewer), id)), ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /** DELETE /rag/documents/:id: it leaves the searches (its chunks and vectors are deleted) */
    async remove(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.DELETE, async ({ viewer, httpExec }) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            const document = await ragService().remove(ownerFilterOf(viewer), id);
            await recordAudit({
                action: "rag_document.deleted", entity: "rag_document", entityId: String(document.id),
                changes: { source: document.source, collection: document.collection }, context: eventContextOf(reqHandler.getResponse()),
            });
            return httpExec.successAction(documentToResponse({ ...document, is_deleted: true, chunk_count: 0 }), ConstHTTPRequest.DELETE_SUCCESS);
        });
    }

    /** POST /rag/search { query, collection?, k? }: the chunks, without asking a model (free with the local embeddings) */
    async search(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ viewer, httpExec }) => {
            const input = readQueryInput(reqHandler.getRequest().body, "query", config.AI);
            const found = await ragService().search({ ownerId: viewer.userId, collection: input.collection }, input.text,
                input.k ?? config.AI.RAG.TOP_K, { purpose: "rag:search", userId: viewer.userId });
            return httpExec.successAction({ mode: found.mode, hits: found.hits.map(hitToResponse) }, ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    /** POST /rag/ask { question, collection?, k? }: an answer from the documents, with its citations checked */
    async ask(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ viewer, httpExec }) => {
            const input = readQueryInput(reqHandler.getRequest().body, "question", config.AI);
            const answer = await ragService().ask({ ownerId: viewer.userId, collection: input.collection }, input.text,
                { purpose: "rag:ask", userId: viewer.userId }, input.k ?? config.AI.RAG.TOP_K);
            return httpExec.successAction(answerToResponse(answer), ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        const userId = reqHandler.getResponse().locals.jwtData?.id;
        return this.answerRules(reqHandler, error, RAG_RULES, userId === undefined ? null : String(userId));
    }
}
