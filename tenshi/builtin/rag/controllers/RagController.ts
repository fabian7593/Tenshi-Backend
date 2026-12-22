import { RequestHandler } from "@TenshiJS/modules/index";
import { config } from "@TenshiJS/index";
import ActionController, { RequestViewer } from "@TenshiJS/generics/Controller/ActionController";
import { RagDocument, RagDocumentStatus } from "@TenshiJS/entity/RagDocument";
import { ConstFunctions, ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { idParam, pageOf, paginationOf, textQuery } from "@TenshiJS/helpers/RequestParams";
import { recordAudit } from "@TenshiJS/audit/AuditRecorder";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { sendFileOf, textViewOf } from "@TenshiJS/ai/rag/RagFiles";
import { RagError, ragService } from "@TenshiJS/ai/rag/RagService";
import { assertManagesSources, canDownloadSources, sharingAgencyOfRequest, spaceOfUser } from "@TenshiJS/ai/rag/RagAccess";
import { assertSourceRoom, sourceLimitsOf } from "@TenshiJS/ai/rag/RagLimits";
import { languageOfUser } from "@TenshiJS/i18n/PersonLanguage";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";
import { RAG_RULES } from "@TenshiJS/builtin/rag/utils/RagErrorRules";
import { RAG_DOWNLOAD_PERMISSION } from "@TenshiJS/builtin/rag/utils/RagPermissions";
import {
    answerToResponse, collectionOf, documentToResponse, hitToResponse, RAG_DOCUMENT_STATES, readDocumentInput, readQueryInput, readShareInput,
    textViewToResponse, versionToResponse,
} from "@TenshiJS/builtin/rag/dtos/RagDTO";

/** 3.1.8: the space of the request, the owner of its wallet of credits: the person (single mode) or the active organization. */
function spaceOf(viewer: RequestViewer): string {
    return spaceOfUser(viewer.userId);
}

/**
 * Whose documents a request lists, reads and deletes. Multi-tenant: the sources of the active organization. Single mode:
 * everybody their own; the super admin and the admin role every one (null). Searches and questions always read the space
 * of the request: an admin does not search inside the documents of others.
 */
function readerSpaceOf(viewer: RequestViewer): string | null {
    if (isMultiTenant()) return spaceOf(viewer);
    return viewer.isAdmin || viewer.role === config.ROLES.ADMIN_ROLE ? null : viewer.userId;
}

/** Multi-tenant: adding, replacing or deleting a source of the organization needs rag.manage too (403). */
function assertManages(viewer: RequestViewer): Promise<void> {
    return assertManagesSources(viewer.role);
}

/** The agency whose shared sources the request reads too (a client workspace it still owns), else null. */
function agencyOfRequest(): Promise<string | null> {
    return sharingAgencyOfRequest();
}

/*
    The documents, searches and questions of the RAG (see RagRoutes.ts). A document is indexed by a job
    of the queue: its answer says "queued", and GET /rag/documents/:id says when it is "indexed".
    3.1.8: the documents are the sources of a space (RagSpace.ts), with their versions; an agency shares
    some of its sources, read only, with the client workspaces it still owns.
*/
export default class RagController extends ActionController {

    constructor() {
        super(RagDocument);
    }

    /** POST /rag/documents { source, text } | { extraction_id }, collection?, title? */
    async ingest(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ viewer, httpExec }) => {
            await assertManages(viewer);
            const input = readDocumentInput(reqHandler.getRequest().body, config.AI);
            const scope = { space: spaceOf(viewer), collection: input.collection };
            // 3.1.9: the limits of the sources of the plan (402 rag_limit)
            const checkRoom = (change: { newDocument: boolean; chars: number }) => assertSourceRoom(viewer.userId, scope.space, change);
            const result = input.extractionId !== null
                ? await ragService().ingestExtraction(scope, viewer.userId, input.extractionId, input.title, checkRoom)
                : await ragService().ingest({ scope, source: input.source!, text: input.text!, title: input.title, uploadedBy: viewer.userId, checkRoom });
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
            const { rows, total } = await ragService().list(readerSpaceOf(viewer), { collection, status: status as RagDocumentStatus | null }, page, size);
            const names = await ragService().uploaderNames(rows.map(row => row.user_id));
            return httpExec.successAction(rows.map(row => documentToResponse(row, names)), ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        });
    }

    /** GET /rag/shared?collection=&status=&page=&size=: the sources the agency shares with this client workspace (read only) */
    async listShared(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ httpExec }) => {
            const request = reqHandler.getRequest();
            const { page, size } = pageOf(request);
            const status = textQuery(request.query.status, 20);
            if (status !== null && !RAG_DOCUMENT_STATES.includes(status as RagDocumentStatus)) {
                return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.VALIDATIONS, `status must be one of: ${RAG_DOCUMENT_STATES.join(", ")}`);
            }
            const collection = request.query.collection === undefined ? null : collectionOf(request.query.collection);
            const agencyId = await agencyOfRequest();
            // Not a client workspace of an agency: nothing is shared with it
            const { rows, total } = agencyId === null ? { rows: [], total: 0 }
                : await ragService().listShared(agencyId, { collection, status: status as RagDocumentStatus | null }, page, size);
            return httpExec.successAction(rows.map(row => documentToResponse({ ...row, fromAgency: true })), ConstHTTPRequest.GET_ALL_SUCCESS,
                paginationOf(total, page, size));
        });
    }

    /** GET /rag/documents/:id: its state (queued, indexing, indexed, failed) and its chunks */
    async get(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ viewer, httpExec }) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            return httpExec.successAction(documentToResponse(await ragService().get(readerSpaceOf(viewer), id, await agencyOfRequest())),
                ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /** GET /rag/documents/:id/versions: who added each version of the source and when, the newest first */
    async versions(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ viewer, httpExec }) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            const { fromAgency, versions } = await ragService().versionsOf(readerSpaceOf(viewer), id, await agencyOfRequest());
            return httpExec.successAction(versions.map(version => versionToResponse(version, fromAgency)), ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    /** GET /rag/documents/:id/text: 3.1.27, what the AI reads of a source, to read it on the screen (no credits) */
    async text(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ viewer, httpExec }) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            const document = await ragService().get(readerSpaceOf(viewer), id, await agencyOfRequest());
            const canDownload = await canDownloadSources(viewer.role, document.fromAgency === true);
            return httpExec.successAction(textViewToResponse(document, await textViewOf(document), canDownload), ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /** GET /rag/documents/:id/file: 3.1.27, the file of a source (the original PDF or Word file, or the text), with rag.download */
    async download(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ viewer, httpExec }) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            const document = await ragService().get(readerSpaceOf(viewer), id, await agencyOfRequest());
            if (!(await canDownloadSources(viewer.role, document.fromAgency === true))) {
                throw new RagError("FORBIDDEN", `Downloading the sources of the company needs the permission ${RAG_DOWNLOAD_PERMISSION}`);
            }
            await recordAudit({
                action: "rag_document.downloaded", entity: "rag_document", entityId: String(document.id),
                changes: { source: document.source, revision: document.revision }, context: eventContextOf(reqHandler.getResponse()),
            });
            await sendFileOf(reqHandler.getRequest(), reqHandler.getResponse(), document);
        });
    }

    /** PATCH /rag/documents/:id { shared_with_clients }: an agency shares (or stops sharing) a source with its client workspaces */
    async share(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            const shared = readShareInput(reqHandler.getRequest().body);
            const document = await ragService().setShared(isMultiTenant() ? currentOrganizationId() : null, id, shared);
            await recordAudit({
                action: "rag_document.sharing_changed", entity: "rag_document", entityId: String(document.id),
                changes: { source: document.source, collection: document.collection, shared_with_clients: shared },
                context: eventContextOf(reqHandler.getResponse()),
            });
            return httpExec.successAction(documentToResponse(document), ConstHTTPRequest.UPDATE_SUCCESS);
        });
    }

    /** DELETE /rag/documents/:id: it leaves the searches (its chunks and vectors are deleted) */
    async remove(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.DELETE, async ({ viewer, httpExec }) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            await assertManages(viewer);
            const document = await ragService().remove(readerSpaceOf(viewer), id);
            await recordAudit({
                action: "rag_document.deleted", entity: "rag_document", entityId: String(document.id),
                changes: { source: document.source, collection: document.collection }, context: eventContextOf(reqHandler.getResponse()),
            });
            return httpExec.successAction(documentToResponse({ ...document, is_deleted: true, chunk_count: 0 }), ConstHTTPRequest.DELETE_SUCCESS);
        });
    }

    /** GET /rag/limits?chars=: 3.1.9, the sources of my space against my plan, the limits of one file, and what indexing [chars] costs */
    async limits(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ viewer, httpExec }) => {
            const raw = reqHandler.getRequest().query.chars;
            const chars = raw === undefined || raw === "" ? null : Number(raw);
            if (chars !== null && (!Number.isInteger(chars) || chars < 0 || chars > config.AI.LIMITS.MAX_DOCUMENT_CHARS)) {
                return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.VALIDATIONS,
                    `chars must be an integer between 0 and ${config.AI.LIMITS.MAX_DOCUMENT_CHARS}`);
            }
            return httpExec.successAction(await sourceLimitsOf(viewer.userId, spaceOf(viewer), chars), ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    /** POST /rag/search { query, collection?, k? }: the chunks, without asking a model (free with the local embeddings) */
    async search(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ viewer, httpExec }) => {
            const input = readQueryInput(reqHandler.getRequest().body, "query", config.AI);
            const found = await ragService().search({ space: spaceOf(viewer), collection: input.collection }, input.text,
                input.k ?? config.AI.RAG.TOP_K, { purpose: "rag:search", userId: viewer.userId }, await agencyOfRequest());
            return httpExec.successAction({ mode: found.mode, hits: found.hits.map(hitToResponse) }, ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    /** POST /rag/ask { question, collection?, k? }: an answer from the documents, with its citations checked */
    async ask(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ viewer, httpExec }) => {
            const input = readQueryInput(reqHandler.getRequest().body, "question", config.AI);
            const answer = await ragService().ask({ space: spaceOf(viewer), collection: input.collection }, input.text,
                { purpose: "rag:ask", userId: viewer.userId, language: await languageOfUser(viewer.userId) }, input.k ?? config.AI.RAG.TOP_K, await agencyOfRequest());
            return httpExec.successAction(answerToResponse(answer), ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        const userId = reqHandler.getResponse().locals.jwtData?.id;
        return this.answerRules(reqHandler, error, RAG_RULES, userId === undefined ? null : String(userId));
    }
}
