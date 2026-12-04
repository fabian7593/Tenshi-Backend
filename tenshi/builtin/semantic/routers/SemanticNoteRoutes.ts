import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import SemanticNoteController from "@TenshiJS/builtin/semantic/controllers/SemanticNoteController";
import SemanticNoteDTO from "@TenshiJS/builtin/semantic/dtos/SemanticNoteDTO";

/**
 * Sample routes of semantic search (module semantic: MODULES.semantic). Role module: SEMANTIC_NOTE.
 *   POST /semantic_note/add      { title, content, embedding: number[] }
 *   POST /semantic_note/search   { vector: number[], limit?: number }
 *   GET  /semantic_note/get_all  (without the embeddings)
 */
class SemanticNoteRoutes extends GenericRoutes {
    constructor() {
        super(new SemanticNoteController(), "/semantic_note");
    }

    protected initializeRoutes() {
        this.router.post(`${this.getRouterName()}/add`, async (req: Request, res: Response) => {
            const requestHandler: RequestHandler =
                new RequestHandlerBuilder(res, req)
                    .setAdapter(new SemanticNoteDTO(req))
                    .setMethod("insertSemanticNote")
                    .isValidateRole("SEMANTIC_NOTE")
                    .setRequiredFiles([req.body?.title, req.body?.content, req.body?.embedding], ["title", "content", "embedding"])
                    .build();

            this.getController().insert(requestHandler);
        });

        this.router.post(`${this.getRouterName()}/search`, async (req: Request, res: Response) => {
            const requestHandler: RequestHandler =
                new RequestHandlerBuilder(res, req)
                    .setAdapter(new SemanticNoteDTO(req))
                    .setMethod("searchSemanticNotes")
                    .isValidateRole("SEMANTIC_NOTE")
                    .isLogicalDelete()
                    .setDynamicRoleValidationByEntityField([["CUSTOMER", "user_id"]])
                    .build();

            (this.getController() as SemanticNoteController).search(requestHandler);
        });

        this.router.get(`${this.getRouterName()}/get_all`, async (req: Request, res: Response) => {
            const requestHandler: RequestHandler =
                new RequestHandlerBuilder(res, req)
                    .setAdapter(new SemanticNoteDTO(req))
                    .setMethod("getSemanticNotes")
                    .isValidateRole("SEMANTIC_NOTE")
                    .isLogicalDelete()
                    .setDynamicRoleValidationByEntityField([["CUSTOMER", "user_id"]])
                    .build();

            this.getController().getAll(requestHandler);
        });
    }
}

export default SemanticNoteRoutes;
