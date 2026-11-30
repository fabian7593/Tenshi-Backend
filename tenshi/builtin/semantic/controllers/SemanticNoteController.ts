import { GenericController, RequestHandler, JWTObject } from "@TenshiJS/modules/index";
import { SemanticNote } from "@TenshiJS/entity/SemanticNote";
import HttpAction from "@TenshiJS/helpers/HttpAction";
import GenericRepository from "@TenshiJS/generics/Repository/GenericRepository";
import { ConstHTTPRequest, ConstStatusJson } from "@TenshiJS/consts/Const";
import { jwtUserId } from "@TenshiJS/generics/Controller/GenericController";
import { assertVector, VectorValidationError } from "@TenshiJS/persistance/Vector/VectorSupport";
import { config } from "@TenshiJS/index";

/*
    Sample of semantic search with vectors (module semantic, MariaDB 11.7+).
    The client (or another service of the application) computes the embeddings with the model it
    wants and sends the numbers: Tenshi stores them and finds the nearest ones with the vector index.
*/
export default class SemanticNoteController extends GenericController {

    constructor() {
        super(SemanticNote);
    }

    /** POST /semantic_note/add { title, content, embedding: number[] }: the owner is the user of the token. */
    async insert(reqHandler: RequestHandler): Promise<any> {
        return this.getService().insertService(reqHandler, async (jwtData: JWTObject | null, httpExec: HttpAction) => {
            try {
                const note = reqHandler.getAdapter().entityFromPostBody() as SemanticNote;
                assertVector(note.embedding, config.VECTOR.DIMENSIONS);
                note.user_id = jwtData ? String(jwtData.id) : null;

                const saved = await this.getRepository().add(note);
                return httpExec.successAction(reqHandler.getAdapter().entityToResponse(saved), ConstHTTPRequest.INSERT_SUCCESS);
            } catch (error: any) {
                if (error instanceof VectorValidationError) {
                    return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.VALIDATIONS, error.message);
                }
                return await httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
            }
        });
    }

    /**
     * POST /semantic_note/search { vector: number[], limit?: number }: the nearest notes (inside the
     * scope of the route: a CUSTOMER only searches its own notes), with their distance.
     */
    async search(reqHandler: RequestHandler): Promise<any> {
        return this.getService().getAllService(reqHandler, async (jwtData: JWTObject, httpExec: HttpAction) => {
            try {
                const body = reqHandler.getRequest().body ?? {};
                const results = await (this.getRepository() as GenericRepository).findNearest({
                    column: "embedding",
                    vector: body.vector,
                    limit: body.limit ?? 10,
                    maxLimit: config.VECTOR.MAX_LIMIT,
                    distance: config.VECTOR.DISTANCE,
                    filters: reqHandler.getFilters()?.where as any,
                    hasLogicalDeleted: reqHandler.getLogicalDelete(),
                });
                const data = results.map(result => ({ ...reqHandler.getAdapter().entityToResponse(result.entity), distance: result.distance }));
                return httpExec.successAction(data, ConstHTTPRequest.GET_ALL_SUCCESS);
            } catch (error: any) {
                if (error instanceof VectorValidationError) {
                    return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.VALIDATIONS, error.message);
                }
                return await httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
            }
        });
    }
}
