import { NextFunction } from "express";
import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import UploadController from "@TenshiJS/builtin/uploads/controllers/UploadController";
import { handleTusRequest, TUS_PATH } from "@TenshiJS/uploads/TusServer";
import { noProbe } from "@TenshiJS/openapi/RouteProbe";

/** The module of the permissions of every route here (upload.create, upload.get_all, ...). */
export const UPLOAD_MODULE = "UPLOAD";

/** Phase 4: who sees the storage of the whole platform and its limits (the super admin; never the admin of a company). */
export const UPLOAD_STORAGE_PERMISSION = "upload.storage";

/**
 * Large files. Every route needs a JWT and a permission of the module UPLOAD.
 *
 *   POST /uploads/files, HEAD PATCH DELETE /uploads/files/:id   the tus protocol (upload.create): POST creates, HEAD asks the offset, PATCH sends a part
 *   GET    /uploads/settings                    chunk size, threshold and the largest file of my plan
 *   GET    /uploads?status=&page=&size=         my uploads, with their progress
 *   GET    /uploads/:id                         the progress of one
 *   POST   /uploads/:id/pause | /resume | /cancel
 *   GET    /imports/importers                   the CSV importers of the application
 *   POST   /imports { importer, upload_id }     starts a CSV import (a job)
 *   GET    /imports?page=&size=, /imports/:id   the progress and the report of wrong rows
 *   POST   /extractions { upload_id }           starts the extraction of the text of a PDF or DOCX
 *   GET    /extractions?page=&size=, /extractions/:id?text=true
 */
class UploadRoutes extends GenericRoutes {
    constructor() {
        super(new UploadController(), "/uploads");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).isValidateRole(UPLOAD_MODULE).setOwnerField("user_id").build();
    }

    protected initializeRoutes() {
        const controller = () => this.getController() as UploadController;
        const base = this.getRouterName();

        // tus: the answer is written by the tus server itself (POST creates; HEAD, PATCH and DELETE are about one upload)
        const tus = noProbe((req: Request, res: Response, next: NextFunction) => { handleTusRequest(req, res).catch(next); });
        this.router.post(TUS_PATH, tus);
        this.router.head(`${TUS_PATH}/:id`, tus);
        this.router.patch(`${TUS_PATH}/:id`, tus);
        this.router.delete(`${TUS_PATH}/:id`, tus);

        // The tus protocol is written by the tus server: its headers are the contract (see the tus.io protocol)
        const tusVersion = { "Tus-Resumable": { description: "The version of the tus protocol", schema: { type: "string", enum: ["1.0.0"] }, example: "1.0.0" } };
        this.describe("post", TUS_PATH, {
            summary: "tus: create an upload",
            noBody: true,
            headers: {
                ...tusVersion,
                "Upload-Length": { description: "Size of the file in bytes", schema: { type: "integer" }, example: "{{upload_size_bytes}}" },
                "Upload-Metadata": { description: "filename and checksum, as tus metadata (base64 values)", example: "filename {{upload_filename_b64}}" },
            },
        });
        this.describe("head", `${TUS_PATH}/:id`, { summary: "tus: how many bytes the server has", headers: tusVersion });
        this.describe("patch", `${TUS_PATH}/:id`, {
            summary: "tus: send a part of the file",
            contentType: "application/offset+octet-stream",
            headers: {
                ...tusVersion,
                "Upload-Offset": { description: "Where this part starts (HEAD tells it)", schema: { type: "integer" }, example: "{{upload_offset}}" },
            },
        });
        this.describe("delete", `${TUS_PATH}/:id`, { summary: "tus: cancel an upload", headers: tusVersion });

        this.router.get(`${base}/settings`, (req: Request, res: Response) => controller().settings(this.handler(req, res, "getUploadSettings")));
        // Phase 4: the storage of the whole platform, for the super admin (before /uploads/:id)
        this.router.get(`${base}/storage`, (req: Request, res: Response) =>
            controller().storage(new RequestHandlerBuilder(res, req).setMethod("getUploadStorage").requirePermission(UPLOAD_STORAGE_PERMISSION).build()));
        this.describe("get", `${base}/storage`, {
            summary: "The storage of the platform: the space in use and the limits (super admin)",
            description: "used_bytes and files: the finished uploads still kept; in_progress: the uploads not finished yet (active or paused); top_owners: the "
                + "companies (a person in a SaaS without companies) that use the most; limits: the configuration (UPLOADS); plans: the largest file of each "
                + "plan (max_file_mb null: the plan has no limit of its own, default_max_file_mb applies), empty without the module billing.",
            responseExample: {
                provider: "local", used_bytes: 734003200, files: 412, in_progress: { count: 2, bytes: 1048576 },
                top_owners: [{ id: "8d0c2a4e-3f43-4b7e-9a3c-0d1e2f3a4b5c", name: "A restaurant", used_bytes: 524288000, files: 120 }],
                limits: { default_max_file_mb: 1024, chunk_size_mb: 8, resumable_threshold_mb: 10, expiration_hours: 24, import_max_errors: 500, import_preview_rows: 1000 },
                plans: [{ code: "pro", name: "Pro", max_file_mb: 2048 }, { code: "free", name: "Free", max_file_mb: null }],
            },
        });
        this.router.get(base, (req: Request, res: Response) => controller().list(this.handler(req, res, "getMyUploads")));
        this.describe("get", base, { summary: "My uploads with their progress, the newest first", paged: true, query: { status: { type: "string", description: "Only the uploads in this state" } } });
        this.router.get(`${base}/:id`, (req: Request, res: Response) => controller().get(this.handler(req, res, "getUpload")));
        for (const what of ["pause", "resume", "cancel"] as const) {
            this.router.post(`${base}/:id/${what}`, (req: Request, res: Response) => controller().change(this.handler(req, res, `${what}Upload`), what));
            this.describe("post", `${base}/:id/${what}`, { noBody: true, summary: `${what[0].toUpperCase()}${what.slice(1)} an upload (the id of GET /uploads, or the one tus gave it)` });
        }

        this.router.get("/imports/importers", (req: Request, res: Response) => controller().importers(this.handler(req, res, "getCsvImporters")));
        // Phase 4: the four steps of an import (upload, match the columns, preview, import) and the rows with errors
        this.router.get("/imports/importers/:name", (req: Request, res: Response) => controller().importer(this.handler(req, res, "getCsvImporter")));
        this.describe("get", "/imports/importers/:name", {
            summary: "One importer: what it fills and its columns, in my language (the step \"match the columns\")",
            description: "label: what it fills (\"Customers\"); each column: field (what it fills), header (the name the file usually has; aliases: other names that "
                + "match by themselves), label and hint (for the person, in the language of Accept-Language), required.",
            responseExample: {
                name: "customers", label: "Customers", delimiter: ",",
                columns: [
                    { field: "name", header: "name", aliases: [], label: "Name", hint: null, required: true },
                    { field: "email", header: "email", aliases: ["e-mail"], label: "Email", hint: "Where they get the invitation", required: true },
                ],
            },
        });
        const columnsSchema = {
            type: "object", additionalProperties: { type: "string", maxLength: 200 },
            description: "The columns the person matched: field of the importer -> header of the file (\"\" = that field is not imported). Without it the columns are found by their headers.",
        };
        this.router.post("/imports/preview", (req: Request, res: Response) => controller().previewImport(this.handler(req, res, "previewCsvImport")));
        this.describe("post", "/imports/preview", {
            summary: "Preview an import: which column fills each field and the rows that would fail and why, before anything is saved",
            description: "Reads up to UPLOADS.IMPORT_PREVIEW_ROWS rows (complete: false when the file has more) and checks each one as the import will. missing: the "
                + "required fields without a column (the import cannot start until they have one; the rows are not checked then). problems: the first 50 "
                + "wrong rows (the line of the file and what is wrong); sample: the first good rows. A row the database refuses when it is saved (a "
                + "duplicate) is only known by the import.",
            body: {
                type: "object", required: ["importer", "upload_id"],
                properties: {
                    importer: { type: "string", description: "The name of a registered importer (GET /imports/importers)" },
                    upload_id: { type: ["integer", "string"], description: "A finished upload of the user: its row id (GET /uploads) or the id tus gave it (the end of its address)" },
                    columns: columnsSchema,
                },
            },
            example: { importer: "customers", upload_id: 12, columns: { email: "E-mail address" } },
            responseExample: {
                importer: "customers", headers: ["Name", "E-mail address"],
                columns: [{ field: "name", label: "Name", required: true, header: "Name" }, { field: "email", label: "Email", required: true, header: "E-mail address" }],
                missing: [], rows_checked: 123, complete: true, good_rows: 120, failed_rows: 3,
                problems: [{ line: 7, errors: ["email is required"] }],
                sample: [{ line: 2, values: { name: "A customer", email: "customer@example.com" } }],
            },
        });
        this.router.post("/imports", (req: Request, res: Response) => controller().createImport(this.handler(req, res, "createCsvImport")));
        this.describe("post", "/imports", {
            summary: "Import the rows of a finished CSV upload with a registered importer",
            description: "The import is a task of the person who starts it: it shows in their My tasks (GET /me/jobs), with the name of the file.",
            body: {
                type: "object", required: ["importer", "upload_id"],
                properties: {
                    importer: { type: "string", description: "The name of a registered importer (GET /imports/importers)" },
                    upload_id: { type: ["integer", "string"], description: "A finished upload of the user: its row id (GET /uploads) or the id tus gave it (the end of its address)" },
                    columns: columnsSchema,
                },
            },
            example: { importer: "products", upload_id: 12 },
        });
        this.router.get("/imports", (req: Request, res: Response) => controller().listImports(this.handler(req, res, "getCsvImports")));
        this.describe("get", "/imports", { summary: "My CSV imports with their progress, the newest first", paged: true });
        this.router.get("/imports/:id/errors.csv", (req: Request, res: Response) => controller().importErrors(this.handler(req, res, "getCsvImportErrors")));
        this.describe("get", "/imports/:id/errors.csv", {
            summary: "Download the rows with errors of an import: the rows as they were in the file, with a last column that says what is wrong",
            description: "Fix them and import this same file again. Only the wrong rows the import kept (UPLOADS.IMPORT_MAX_ERRORS); when the file is no longer in "
                + "the storage, each line has its number and its problem. A text that begins with = + - or @ never runs as a formula. The answer is the "
                + "file itself (text/csv, UTF-8).",
            responseContentType: "application/octet-stream",
        });
        this.router.get("/imports/:id", (req: Request, res: Response) => controller().getImport(this.handler(req, res, "getCsvImport")));

        this.router.post("/extractions", (req: Request, res: Response) => controller().createExtraction(this.handler(req, res, "createTextExtraction")));
        this.describe("post", "/extractions", {
            summary: "Extract the text of a finished upload (PDF, DOCX, plain text)",
            body: {
                type: "object", required: ["upload_id"],
                properties: { upload_id: { type: ["integer", "string"], description: "A finished upload of the user: its row id (GET /uploads) or the id tus gave it (the end of its address)" } },
            },
            example: { upload_id: 12 },
        });
        this.router.get("/extractions", (req: Request, res: Response) => controller().listExtractions(this.handler(req, res, "getTextExtractions")));
        this.describe("get", "/extractions", { summary: "My text extractions, the newest first", paged: true });
        this.router.get("/extractions/:id", (req: Request, res: Response) => controller().getExtraction(this.handler(req, res, "getTextExtraction")));
    }
}

export default UploadRoutes;

