/*
    Controller of the upload routes (resumable uploads, imports and text extraction from an upload).
    The rules live in the services; this file only reads the request and answers.
*/
import { RequestHandler } from "@TenshiJS/modules/index";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import ActionController, { RequestViewer } from "@TenshiJS/generics/Controller/ActionController";
import { Upload, UploadStatus } from "@TenshiJS/entity/Upload";
import { ConstFunctions, ConstHTTPRequest, ConstStatusJson } from "@TenshiJS/consts/Const";
import { idParam, pageOf, paginationOf, textQuery } from "@TenshiJS/helpers/RequestParams";
import { recordAudit } from "@TenshiJS/audit/AuditRecorder";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { uploadService } from "@TenshiJS/uploads/UploadService";
import { deleteTusFile } from "@TenshiJS/uploads/TusServer";
import { importService } from "@TenshiJS/imports/ImportService";
import { csvImporterNames, describeImporter, getCsvImporter } from "@TenshiJS/imports/CsvImporters";
import { previewImport } from "@TenshiJS/imports/ImportPreview";
import { importErrorsFile } from "@TenshiJS/imports/ImportErrorsFile";
import { storageOverview } from "@TenshiJS/uploads/StorageOverview";
import { extractionService } from "@TenshiJS/extraction/ExtractionService";
import { UPLOAD_RULES } from "@TenshiJS/builtin/uploads/utils/UploadErrorRules";
import { extractionToResponse, importToResponse, readUploadRef, uploadToResponse } from "@TenshiJS/builtin/uploads/dtos/UploadDTO";

const STATES: ReadonlyArray<string> = ["active", "paused", "complete", "expired", "canceled"];

/** The upload of the path: its row id (a whole number) or the id tus gave it (phase 4: the tray knows only that one). */
function uploadRefParam(raw: unknown): number | string | null {
    const text = String(raw ?? "");
    if (/^[1-9]\d{0,9}$/.test(text)) return Number(text);
    return /^[A-Za-z0-9_-]{8,64}$/.test(text) ? text : null;
}

/** The status of the answer of each refusal. */
/**
 * Who sees the uploads of whom: everybody sees their own; the super admin and the admin role see the ones of
 * their organization (all of them in single mode). The scope of the permission does not decide it: the client role
 * has the permission for every row, and still sees only what it uploaded.
 */
function scopeOf(viewer: RequestViewer): "own" | "all" {
    return viewer.isAdmin || viewer.role === ConfigManager.getInstance().getConfig().ROLES.ADMIN_ROLE ? "all" : "own";
}

/*
    What the user does with its uploads, imports and extractions (see UploadRoutes.ts). The bytes of an
    upload travel through the tus endpoint; these routes show the progress and let the user pause,
    resume or cancel, and start the jobs that read a finished file.
*/
export default class UploadController extends ActionController {

    constructor() {
        super(Upload);
    }

    //*************************************** */
    //   Uploads
    //*************************************** */

    /** GET /uploads/settings: what a client needs to choose the normal upload or the resumable one */
    async settings(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ viewer, httpExec }) =>
            httpExec.successAction(await uploadService().settingsFor(viewer.userId), ConstHTTPRequest.GET_ALL_SUCCESS));
    }

    /** GET /uploads?status=&page=&size=: my uploads (an admin with the scope "all": the ones of the organization) */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ viewer, httpExec }) => {
            const { page, size } = pageOf(reqHandler.getRequest());
            const status = textQuery(reqHandler.getRequest().query.status, 20);
            if (status !== null && !STATES.includes(status)) {
                return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.VALIDATIONS, `status must be one of: ${STATES.join(", ")}`);
            }
            const { rows, total } = await uploadService().list({ userId: viewer.userId, scope: scopeOf(viewer) }, status as UploadStatus | null, page, size);
            return httpExec.successAction(rows.map(uploadToResponse), ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        });
    }

    /** GET /uploads/:id: the progress of one upload */
    async get(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ viewer, httpExec }) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            return httpExec.successAction(uploadToResponse(await uploadService().get({ userId: viewer.userId, scope: scopeOf(viewer) }, id)), ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /** POST /uploads/:id/pause | resume | cancel */
    async change(reqHandler: RequestHandler, what: "pause" | "resume" | "cancel"): Promise<any> {
        return this.run(reqHandler, what === "cancel" ? ConstFunctions.DELETE : ConstFunctions.UPDATE, async ({ viewer, httpExec }) => {
            const id = uploadRefParam(reqHandler.getRequest().params?.id);
            if (id === null) return httpExec.paramsError();
            const service = uploadService();
            const actor = { userId: viewer.userId, scope: scopeOf(viewer) };
            const row = what === "pause" ? await service.pause(actor, id)
                : what === "resume" ? await service.resume(actor, id)
                : await service.cancel(actor, id, deleteTusFile);
            await recordAudit({
                action: `upload.${what === "cancel" ? "canceled" : what === "pause" ? "paused" : "resumed"}`, entity: "upload", entityId: String(row.id),
                changes: { upload_id: row.upload_id, status: row.status }, context: eventContextOf(reqHandler.getResponse()),
            });
            return httpExec.successAction(uploadToResponse(row), ConstHTTPRequest.UPDATE_SUCCESS);
        });
    }

    //*************************************** */
    //   CSV imports
    //*************************************** */

    /** GET /imports/importers: the names the application registered */
    async importers(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ httpExec }) =>
            httpExec.successAction(csvImporterNames(), ConstHTTPRequest.GET_ALL_SUCCESS));
    }

    /** GET /imports/importers/:name: what an importer fills and its columns, in the language of the person (the step "match the columns") */
    async importer(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ httpExec }) => {
            const importer = getCsvImporter(String(reqHandler.getRequest().params?.name ?? "").slice(0, 100));
            if (importer === null) return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.NOT_FOUND, "Unknown importer");
            return httpExec.successAction(describeImporter(importer, this.textLanguage(reqHandler)), ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /** POST /imports/preview { importer, upload_id, columns? }: the rows that would fail and why, before anything is saved */
    async previewImport(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ viewer, httpExec }) => {
            const body = reqHandler.getRequest().body ?? {};
            const uploadId = readUploadRef(body.upload_id);
            if (typeof body.importer !== "string" || uploadId === null) return httpExec.paramsError();
            const preview = await previewImport(viewer.userId, body.importer, uploadId, body.columns, this.textLanguage(reqHandler));
            return httpExec.successAction(preview, ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /** POST /imports { importer, upload_id, columns? } */
    async createImport(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ viewer, httpExec }) => {
            const body = reqHandler.getRequest().body;
            const uploadId = readUploadRef(body.upload_id);
            if (typeof body.importer !== "string" || uploadId === null) return httpExec.paramsError();
            const row = await importService().create(viewer.userId, body.importer, uploadId, body.columns);
            return httpExec.successAction(importToResponse(row), ConstHTTPRequest.INSERT_SUCCESS);
        });
    }

    /** GET /imports/:id/errors.csv: the rows with errors as they were in the file, with what is wrong (the file itself) */
    async importErrors(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ viewer, httpExec }) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            const file = await importErrorsFile(await importService().get(viewer.userId, scopeOf(viewer), id));
            const bytes = Buffer.from(file.text, "utf8");
            const res = reqHandler.getResponse();
            res.setHeader("Content-Type", "text/csv; charset=utf-8");
            res.setHeader("Content-Disposition", `attachment; filename="${file.name}"`);
            res.setHeader("Content-Length", String(bytes.length));
            res.setHeader("Cache-Control", "private, no-store");
            res.status(200).end(bytes);
            return undefined;
        });
    }

    //*************************************** */
    //   The storage of the platform
    //*************************************** */

    /** GET /uploads/storage: the space in use and the limits, for the super admin (upload.storage) */
    async storage(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) =>
            httpExec.successAction(await storageOverview(this.textLanguage(reqHandler)), ConstHTTPRequest.GET_ALL_SUCCESS));
    }

    /** GET /imports?page=&size= */
    async listImports(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ viewer, httpExec }) => {
            const { page, size } = pageOf(reqHandler.getRequest());
            const { rows, total } = await importService().list(viewer.userId, scopeOf(viewer), page, size);
            return httpExec.successAction(rows.map(importToResponse), ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        });
    }

    /** GET /imports/:id: the progress and the report of wrong rows */
    async getImport(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ viewer, httpExec }) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            return httpExec.successAction(importToResponse(await importService().get(viewer.userId, scopeOf(viewer), id)), ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    //*************************************** */
    //   Text extraction
    //*************************************** */

    /** POST /extractions { upload_id } */
    async createExtraction(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ viewer, httpExec }) => {
            const uploadId = readUploadRef(reqHandler.getRequest().body.upload_id);
            if (uploadId === null) return httpExec.paramsError();
            const row = await extractionService().create(viewer.userId, uploadId);
            return httpExec.successAction(extractionToResponse(row, false), ConstHTTPRequest.INSERT_SUCCESS);
        });
    }

    /** GET /extractions?page=&size= */
    async listExtractions(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ viewer, httpExec }) => {
            const { page, size } = pageOf(reqHandler.getRequest());
            const { rows, total } = await extractionService().list(viewer.userId, scopeOf(viewer), page, size);
            return httpExec.successAction(rows.map(row => extractionToResponse(row, false)), ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        });
    }

    /** GET /extractions/:id?text=true: the state, and the text when it is asked for */
    async getExtraction(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ viewer, httpExec }) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            const row = await extractionService().get(viewer.userId, scopeOf(viewer), id);
            return httpExec.successAction(extractionToResponse(row, reqHandler.getRequest().query.text === "true"), ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        return this.answerRules(reqHandler, error, UPLOAD_RULES);
    }
}
