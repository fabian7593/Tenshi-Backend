import { NextFunction } from "express";
import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import UploadController from "@TenshiJS/builtin/uploads/controllers/UploadController";
import { handleTusRequest, TUS_PATH } from "@TenshiJS/uploads/TusServer";
import { noProbe } from "@TenshiJS/openapi/RouteProbe";

/** The module of the permissions of every route here (upload.create, upload.get_all, ...). */
export const UPLOAD_MODULE = "UPLOAD";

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
        this.router.get(base, (req: Request, res: Response) => controller().list(this.handler(req, res, "getMyUploads")));
        this.describe("get", base, { summary: "My uploads with their progress, the newest first", paged: true, query: { status: { type: "string", description: "Only the uploads in this state" } } });
        this.router.get(`${base}/:id`, (req: Request, res: Response) => controller().get(this.handler(req, res, "getUpload")));
        for (const what of ["pause", "resume", "cancel"] as const) {
            this.router.post(`${base}/:id/${what}`, (req: Request, res: Response) => controller().change(this.handler(req, res, `${what}Upload`), what));
            this.describe("post", `${base}/:id/${what}`, { noBody: true, summary: `${what[0].toUpperCase()}${what.slice(1)} an upload (the id of GET /uploads, not the one of tus)` });
        }

        this.router.get("/imports/importers", (req: Request, res: Response) => controller().importers(this.handler(req, res, "getCsvImporters")));
        this.router.post("/imports", (req: Request, res: Response) => controller().createImport(this.handler(req, res, "createCsvImport")));
        this.describe("post", "/imports", {
            summary: "Import the rows of a finished CSV upload with a registered importer",
            body: {
                type: "object", required: ["importer", "upload_id"],
                properties: {
                    importer: { type: "string", description: "The name of a registered importer (GET /imports/importers)" },
                    upload_id: { type: ["integer", "string"], description: "A finished upload of the user: its row id (GET /uploads) or the id tus gave it (the end of its address)" },
                },
            },
            example: { importer: "products", upload_id: 12 },
        });
        this.router.get("/imports", (req: Request, res: Response) => controller().listImports(this.handler(req, res, "getCsvImports")));
        this.describe("get", "/imports", { summary: "My CSV imports with their progress, the newest first", paged: true });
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

