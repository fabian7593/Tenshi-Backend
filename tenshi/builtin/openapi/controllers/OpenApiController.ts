import path from "path";
import { Request, Response } from "express";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { RequestHandler } from "@TenshiJS/modules/index";
import { AuditLog } from "@TenshiJS/entity/AuditLog";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import HttpAction from "@TenshiJS/helpers/HttpAction";
import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { currentDocument, DOCS_PATH, mayReadContract, OPENAPI_JSON_PATH } from "@TenshiJS/openapi/OpenApiService";

/** The files of swagger-ui-dist the page needs (nothing else of the package is served). */
export const SWAGGER_FILES = ["swagger-ui.css", "swagger-ui-bundle.js", "swagger-ui-standalone-preset.js"];

/** The folder of swagger-ui-dist, or null when the package is not installed (it is an optional dependency). */
export function swaggerUiFolder(): string | null {
    try {
        return require("swagger-ui-dist").getAbsoluteFSPath();
    } catch {
        return null;
    }
}

/** The page of the Swagger UI: only files of this server, so the Content-Security-Policy of helmet allows it. */
export function swaggerPage(title: string): string {
    const escaped = title.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <title>${escaped}</title>
    <link rel="stylesheet" href="${DOCS_PATH}/swagger-ui.css">
</head>
<body>
    <div id="swagger-ui"></div>
    <script src="${DOCS_PATH}/swagger-ui-bundle.js"></script>
    <script src="${DOCS_PATH}/swagger-ui-standalone-preset.js"></script>
    <script src="${DOCS_PATH}/swagger-initializer.js"></script>
</body>
</html>
`;
}

/** What starts the Swagger UI on the document of this server. */
export const SWAGGER_INITIALIZER = `window.ui = SwaggerUIBundle({
    url: "${OPENAPI_JSON_PATH}",
    dom_id: "#swagger-ui",
    deepLinking: true,
    presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
    layout: "StandaloneLayout"
});
`;

/*
    The contract of the API: the OpenAPI document of the routes the modules mount, and the Swagger UI
    to read it. They are public for the security middleware and decide by themselves (see
    mayReadContract): open in development, off or protected in production. The Swagger UI is only
    for development: a browser cannot send the token when it loads the page.
*/
export default class OpenApiController extends ActionController {

    constructor() {
        super(AuditLog);
    }

    /** GET /openapi.json */
    async document(req: Request, res: Response): Promise<void> {
        if (!(await mayReadContract(req, res))) return;
        try {
            const document = await currentDocument();
            if (document === null) {
                new HttpAction(res).dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.OPENAPI_FILE_MISSING);
                return;
            }
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.status(200).send(JSON.stringify(document));
        } catch (error) {
            await new HttpAction(res).generalError(error, "getOpenApiDocument", this.getControllerName());
        }
    }

    /**
     * The pages of the Swagger UI (development only): the page, its starter and the files of
     * swagger-ui-dist. [file] is "" for the page itself.
     */
    async docs(req: Request, res: Response, file: string): Promise<void> {
        const httpExec = new HttpAction(res);
        if (!ConfigManager.getInstance().getConfig().SERVER.IS_DEBUGGING) {
            httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.OPENAPI_NOT_SERVED);
            return;
        }
        const folder = this.uiFolder();
        if (folder === null) {
            httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.SWAGGER_UI_MISSING);
            return;
        }
        if (file === "") {
            res.type("html").send(swaggerPage(`${ConfigManager.getInstance().getConfig().COMPANY.NAME} API`));
        } else if (file === "swagger-initializer.js") {
            res.type("js").send(SWAGGER_INITIALIZER);
        } else if (SWAGGER_FILES.includes(file)) {
            res.type(path.extname(file)).sendFile(path.join(folder, file));
        } else {
            httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.OPENAPI_NOT_SERVED);
        }
    }

    /** Where swagger-ui-dist is (null without the package); a subclass can say otherwise. */
    protected uiFolder(): string | null {
        return swaggerUiFolder();
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        return this.httpExec(reqHandler).generalError(error, reqHandler.getMethod(), this.getControllerName());
    }
}
