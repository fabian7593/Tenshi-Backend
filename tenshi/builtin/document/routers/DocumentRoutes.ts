/*
    The routes of the sample document module: CRUD, file upload with multer (kept in memory until the
    controller stores it) and signed download links.
*/
import { Request, Response, GenericRoutes,
    RequestHandler, RequestHandlerBuilder, 
    FindManyOptions } from "@TenshiJS/modules/index";

import { config } from "@TenshiJS/index";
import { DocumentController, DocumentDTO, multer } from '@TenshiJS/builtin/document/index';
import { getUrlParam } from "@TenshiJS/utils/generalUtils";
import { noProbe } from "@TenshiJS/openapi/RouteProbe";
import { DOCUMENT_LIST } from "@TenshiJS/generics/CoreListSpecs";

const storage = multer.memoryStorage(); // The file stays in memory until the controller stores it

/**
 * The upload of one field "file". Built on every request, so FILE_STORAGE.GENERAL.MAX_FILE_SIZE (MB)
 * can change without a restart.
 */
const upload = {
    single: (field: string) => (req: Request, res: Response, next: (error?: any) => void) =>
        multer({ storage, limits: { fileSize: config.FILE_STORAGE.GENERAL.MAX_FILE_SIZE * 1024 * 1024 } }).single(field)(req, res, next),
};

class DocumentRoutes extends GenericRoutes {
    constructor() {
        super(new DocumentController());
    }

    protected initializeRoutes() {

        this.router.get(`${this.getRouterName()}/get_by_filters`, async (req: Request, res: Response) => {
            const nameParam : string | null = getUrlParam("name", req) || null;
            const extensionParam : string | null = getUrlParam("ext", req) || null;
            const actionTypeParam : string | null = getUrlParam("action_type", req) || null;
            const typeParam : string | null = getUrlParam("type", req) || null;
            const tableParam : string | null = getUrlParam("table", req) || null;
            const userId : string | null = getUrlParam("user_id", req) || null;
            const idForTable : string | null = getUrlParam("id_for_table", req) || null;
        
            const options: FindManyOptions = {};
            if(nameParam != null){
                // ?name= is the title column (before 2.0 "name" was used as a column and the query failed)
                options.where = { ...options.where, title: nameParam};
            }
        
            if(extensionParam != null){
                options.where = { ...options.where, extension: extensionParam};
            }
        
            if(actionTypeParam != null){
                options.where = { ...options.where, action_type: actionTypeParam};
            }
        
            if(typeParam != null){
                options.where = { ...options.where, type: typeParam};
            }
        
            if(tableParam != null){
                options.where = { ...options.where, table: tableParam};
            }
        
            if(userId != null){
                options.where = { ...options.where, user_id: userId};
            }

            if(idForTable != null){
                options.where = { ...options.where, id_for_table: idForTable};
            }
        
            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new DocumentDTO(req))
                                    .setMethod("getDocumentBySomeParams")
                                    .setDynamicRoleValidationByEntityField([["CUSTOMER", "user_id"]])
                                    .setFilters(options)
                                    .isValidateRole("DOCUMENT")
                                    .isLogicalDelete()
                                    .build();
        
            this.getController().getAll(requestHandler);
        });
        
        this.router.get(`${this.getRouterName()}/get_by_code`, async (req: Request, res: Response) => {
          
            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new DocumentDTO(req))
                                    .setMethod("getDocumentByCode")
                                    .setDynamicRoleValidationByEntityField([["CUSTOMER", "user_id"]])
                                    .isValidateRole("DOCUMENT")
                                    .isLogicalDelete()
                                    .build();
        
            this.getController().getByCode(requestHandler);
        });
        
        // The file of a document (local storage: streamed after the checks; S3: signed URL)
        this.router.get(`${this.getRouterName()}/file`, async (req: Request, res: Response) => {

            const requestHandler : RequestHandler =
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new DocumentDTO(req))
                                    .setMethod("downloadDocument")
                                    .isValidateRole("DOCUMENT")
                                    .isLogicalDelete()
                                    .setDynamicRoleValidationByEntityField([
                                        ["CUSTOMER", "user_id"]
                                    ])
                                    .build();

            (this.getController() as DocumentController).download(requestHandler);
        });

        // An address of the file that works for a while without a JWT (S3: presigned; local: signed by this server)
        this.router.get(`${this.getRouterName()}/signed_url`, async (req: Request, res: Response) => {

            const requestHandler : RequestHandler =
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new DocumentDTO(req))
                                    .setMethod("signedDocumentUrl")
                                    .isValidateRole("DOCUMENT")
                                    .isLogicalDelete()
                                    .setDynamicRoleValidationByEntityField([
                                        ["CUSTOMER", "user_id"]
                                    ])
                                    .build();

            (this.getController() as DocumentController).signedLink(requestHandler);
        });

        // The signed address is its own proof (HMAC + expiry): no JWT, see FILE_ROUTES_WITHOUT_JWT
        this.router.get(`${this.getRouterName()}/signed/:token`, noProbe((req: Request, res: Response, next: (error?: any) => void) => {
            (this.getController() as DocumentController).signedDownload(req, res).catch(next);
        }));

        this.router.get(`${this.getRouterName()}/get_all`, async (req: Request, res: Response) => {
        
            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new DocumentDTO(req))
                                    .setMethod("getDocuments")
                                    .setListQuery(DOCUMENT_LIST)
                                    .setDynamicRoleValidationByEntityField([["CUSTOMER", "user_id"]])
                                    .isValidateRole("DOCUMENT")
                                    .isLogicalDelete()
                                    .build();
        
            this.getController().getAll(requestHandler);
        });
        
        this.router.post(`${this.getRouterName()}/add`,  upload.single('file'), async (req: Request, res: Response) => {
        
            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new DocumentDTO(req))
                                    .setMethod("insertDocument")
                                    .isValidateRole("DOCUMENT")
                                    .build();
        
            this.getController().insert(requestHandler);
        });
        
        this.router.put(`${this.getRouterName()}/edit`,  upload.single('file'), async (req: Request, res: Response) => {
            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new DocumentDTO(req))
                                    .setMethod("updateDocument")
                                    .isValidateRole("DOCUMENT")
                                    .setDynamicRoleValidationByEntityField([
                                        ["CUSTOMER", "user_id"]
                                    ])
                                    .build();
        
            this.getController().update(requestHandler);
        });
        
        
        this.router.delete(`${this.getRouterName()}/delete`, async (req: Request, res: Response) => {
            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new DocumentDTO(req))
                                    .setMethod("deleteDocument")
                                    .isValidateRole("DOCUMENT")
                                    .isLogicalDelete()
                                    .setDynamicRoleValidationByEntityField([
                                        ["CUSTOMER", "user_id"]
                                    ])
                                    .build();
        
            this.getController().delete(requestHandler);
        });

        // The file travels with the fields of the document as a form (the generator adds the file field)
        this.describe("post", `${this.getRouterName()}/add`, { summary: "Upload a document (a form with the file and its data)", contentType: "multipart/form-data" });
        this.describe("put", `${this.getRouterName()}/edit`, { summary: "Edit a document, with a new file if the form has one", contentType: "multipart/form-data" });
    }

}
export default DocumentRoutes;
