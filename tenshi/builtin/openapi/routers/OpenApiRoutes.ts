import { Request, Response, GenericRoutes } from "@TenshiJS/modules/index";
import OpenApiController from "@TenshiJS/builtin/openapi/controllers/OpenApiController";
import { DOCS_PATH, OPENAPI_JSON_PATH } from "@TenshiJS/openapi/OpenApiService";
import { noProbe } from "@TenshiJS/openapi/RouteProbe";

/**
 * The contract of the API (module openapi):
 *
 *   GET /openapi.json         the OpenAPI 3.1 document of the routes that are mounted (see OpenApiController)
 *   GET /docs                 the Swagger UI (development only)
 *   GET /docs/:file           its files, and the starter that points it at /openapi.json
 *
 * The three are public routes for the security middleware (OPENAPI_ROUTES_WITHOUT_JWT): the
 * controller decides who may read them (SERVER.IS_DEBUGGING, OPENAPI.PRODUCTION).
 */
class OpenApiRoutes extends GenericRoutes {
    constructor() {
        super(new OpenApiController(), "");
    }

    protected initializeRoutes() {
        const controller = () => this.getController() as OpenApiController;

        this.describe("get", OPENAPI_JSON_PATH, {
            summary: "The OpenAPI 3.1 document of this API",
            description: "Open in development. In production it is off (404) or needs a JWT, the API key and the permission openapi.read (OPENAPI.PRODUCTION).",
            response: { type: "object", description: "The OpenAPI document" },
        });
        // These handlers are never probed: building the document runs the probe of every route
        this.router.get(OPENAPI_JSON_PATH, noProbe((req: Request, res: Response) => controller().document(req, res)));

        this.describe("get", DOCS_PATH, { summary: "The Swagger UI (development only)", response: { type: "string" } });
        this.router.get(DOCS_PATH, noProbe((req: Request, res: Response) => controller().docs(req, res, "")));

        this.describe("get", `${DOCS_PATH}/:file`, { summary: "A file of the Swagger UI (development only)", response: { type: "string" } });
        this.router.get(`${DOCS_PATH}/:file`, noProbe((req: Request, res: Response) => controller().docs(req, res, String(req.params.file ?? ""))));
    }
}

export default OpenApiRoutes;
