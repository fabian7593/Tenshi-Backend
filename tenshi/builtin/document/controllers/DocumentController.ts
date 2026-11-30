import { GenericController, RequestHandler, Request, Response } from "@TenshiJS/modules/index";
import { Document } from '@TenshiJS/builtin/document/index';
import { ConstHTTPRequest, ConstStatusJson, ConstMessagesJson } from "@TenshiJS/consts/Const";
import { jwtUserId } from "@TenshiJS/generics/Controller/GenericController";
import HttpAction from "@TenshiJS/helpers/HttpAction";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { answerRuleError } from "@TenshiJS/errors/answerRuleError";
import { sendStoredFile } from "@TenshiJS/uploads/RangeResponse";
import { DocumentForm, DocumentScope, DocumentService } from "@TenshiJS/builtin/document/services/DocumentService";
import { DOCUMENT_RULES } from "@TenshiJS/builtin/document/utils/DocumentErrorRules";

/*
    The routes of the documents (see DocumentRoutes.ts): upload, edit, get by code, the file itself and
    signed download links. The controller reads the request (form, scope of the route), calls
    DocumentService (where the rules of the storage are) and answers; a refusal is a DocumentRuleError
    answered by DOCUMENT_RULES.
*/

export default class DocumentController extends GenericController{

    private readonly documents: DocumentService;

    constructor() {
        super(Document);
        this.documents = new DocumentService(this.getRepository());
    }

    /** The form of an upload: the file (multer), its fields and the DTO of the route. */
    private formOf(reqHandler: RequestHandler): DocumentForm {
        return {
            file: reqHandler.getRequest().file,
            fields: reqHandler.getRequest().body?.fields,
            toDocument: (fields: any) => reqHandler.getAdapter().entityFromPostBodyWithParams!(fields),
        };
    }

    /** The logical delete and the filters (owner scope) of the route. */
    private scopeOf(reqHandler: RequestHandler): DocumentScope {
        return { logicalDelete: reqHandler.getLogicalDelete(), filters: reqHandler.getFilters() };
    }

    /** The answer of an error: a rule of DOCUMENT_RULES, else the database error (500 with a reference). */
    private async answerError(reqHandler: RequestHandler, httpExec: HttpAction, error: unknown, jwtData: JWTObject | null): Promise<any> {
        return (await answerRuleError(httpExec, error, DOCUMENT_RULES))
            ?? httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
    }

    /** POST /document/add: a form with the file and its data. */
    async insert(reqHandler: RequestHandler) : Promise<any> {
        return this.getService().insertService(reqHandler, async (jwtData, httpExec) => {
            try {
                const document = await this.documents.create(this.formOf(reqHandler), jwtData);
                return httpExec.successAction(reqHandler.getAdapter().entityToResponse(document), ConstHTTPRequest.INSERT_SUCCESS);
            } catch (error) {
                return this.answerError(reqHandler, httpExec, error, jwtData);
            }
        });
    }

    /** PUT /document/edit?id=: a new file and data for the document. */
    async update(reqHandler: RequestHandler): Promise<any> {
        return this.getService().updateService(reqHandler, async (jwtData, httpExec, id) => {
            try {
                const document = await this.documents.replace(id!, this.formOf(reqHandler), this.scopeOf(reqHandler));
                return httpExec.successAction(reqHandler.getAdapter().entityToResponse(document), ConstHTTPRequest.UPDATE_SUCCESS);
            } catch (error) {
                return this.answerError(reqHandler, httpExec, error, jwtData);
            }
        });
    }

    /** GET /document/get_by_code?code=: the document (a private one with an address that checks who asks). */
    async getByCode(reqHandler: RequestHandler): Promise<any> {
        return this.getService().getByCodeService(reqHandler, async (jwtData, httpExec, code) => {
            try {
                const document = await this.documents.byCode(code, this.scopeOf(reqHandler));
                return httpExec.successAction(reqHandler.getAdapter().entityToResponse(document), ConstHTTPRequest.GET_BY_ID_SUCCESS);
            } catch (error) {
                return this.answerError(reqHandler, httpExec, error, jwtData);
            }
        });
    }

    /**
     * GET /document/file?id=: the file of a document, after the checks of GET_BY_ID (role, owner
     * scope, logical delete). Local storage streams it; S3 redirects to a signed URL.
     */
    async download(reqHandler: RequestHandler): Promise<any> {
        return this.getService().getByIdService(reqHandler, async (jwtData, httpExec, id) => {
            try {
                const ranged = Boolean(reqHandler.getRequest().headers.range);
                const file = await this.documents.fileToSend(id, this.scopeOf(reqHandler), ranged);
                if ("redirectTo" in file) {
                    return reqHandler.getResponse().redirect(302, file.redirectTo);
                }
                if (!(await sendStoredFile(reqHandler.getRequest(), reqHandler.getResponse(), file.send))) {
                    return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.FILE_NOT_FOUND);
                }
            } catch (error) {
                return this.answerError(reqHandler, httpExec, error, jwtData);
            }
        });
    }

    /**
     * GET /document/signed_url?id=: an address that downloads the file for UPLOADS.SIGNED_URL_MINUTES
     * without a JWT, asked after the checks of GET_BY_ID (role, owner scope, logical delete).
     */
    async signedLink(reqHandler: RequestHandler): Promise<any> {
        return this.getService().getByIdService(reqHandler, async (jwtData, httpExec, id) => {
            try {
                return httpExec.successAction(await this.documents.signedLink(id, this.scopeOf(reqHandler)), ConstHTTPRequest.GET_BY_ID_SUCCESS);
            } catch (error) {
                return this.answerError(reqHandler, httpExec, error, jwtData);
            }
        });
    }

    /** GET /document/signed/:token (no JWT): the file, with Range, while the signed address lasts. Other errors go to next(). */
    async signedDownload(req: Request, res: Response): Promise<any> {
        const httpExec: HttpAction = res.locals.httpExec;
        try {
            const file = await this.documents.signedFile(String(req.params.token ?? ""));
            if (!(await sendStoredFile(req, res, file))) {
                return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.FILE_NOT_FOUND);
            }
        } catch (error) {
            const answered = await answerRuleError(httpExec, error, DOCUMENT_RULES);
            if (answered === null) throw error;
            return answered;
        }
    }
}
