import { defineModule } from "@TenshiJS/modules/defineModule";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { OPENAPI_READ_PERMISSION } from "@TenshiJS/openapi/OpenApiService";
import OpenApiRoutes from "@TenshiJS/builtin/openapi/routers/OpenApiRoutes";

/**
 * Module openapi: the OpenAPI 3.1 document of the API (GET /openapi.json) and the Swagger UI
 * (GET /docs, development only). The document is made from the routes of the modules, so it is
 * never out of date; Postman and the TypeScript client are generated from it (npm run contract).
 */
export const openapiModule = defineModule({
    name: "openapi",
    version: "2.0.0",
    description: "The contract of the API: OpenAPI 3.1 document and Swagger UI",
    enabledByDefault: true,
    disabledMessage: ConstMessagesJson.OPENAPI_DISABLED,
    routes: () => [new OpenApiRoutes()],
    permissions: [
        { key: OPENAPI_READ_PERMISSION, description: "Read GET /openapi.json in production (OPENAPI.PRODUCTION = protected)" },
    ],
});
