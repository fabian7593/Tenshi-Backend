import fs from "fs";
import { Request, Response } from "express";
import ConfigManager, { resolveAppFile } from "tenshi/config/ConfigManager";
import HttpAction from "tenshi/helpers/HttpAction";
import Validations from "tenshi/helpers/Validations";
import { ConstMessagesJson, ConstStatusJson } from "tenshi/consts/Const";
import { moduleRegistry } from "tenshi/modules/ModuleRegistry";
import { getPermissionService } from "tenshi/rbac/PermissionService";
import { buildOpenApiDocument, OpenApiDocument } from "tenshi/openapi/OpenApiBuilder";
import { routeRegistry } from "tenshi/openapi/RouteRegistry";

/** The permission that reads the document in production (OPENAPI.PRODUCTION = "protected"). */
export const OPENAPI_READ_PERMISSION = "openapi.read";

/** Where the document and the Swagger UI are served. */
export const OPENAPI_JSON_PATH = "/openapi.json";
export const DOCS_PATH = "/docs";

/**
 * Whether the request may read the document, answering it when not:
 *  - SERVER.IS_DEBUGGING (development): always;
 *  - production with OPENAPI.PRODUCTION "off" (default): 404, as if the route did not exist;
 *  - production with "protected": a JWT, the API key (when SERVER.VALIDATE_API_KEY is on) and the
 *    permission "openapi.read" (401 or 403 otherwise).
 * The routes are public for the security middleware: this is their only gate.
 */
export async function mayReadContract(req: Request, res: Response): Promise<boolean> {
    const config = ConfigManager.getInstance().getConfig();
    const httpExec = new HttpAction(res);
    if (config.SERVER.IS_DEBUGGING) {
        return true;
    }
    if (config.OPENAPI.PRODUCTION !== "protected") {
        httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.OPENAPI_NOT_SERVED);
        return false;
    }
    const validation = new Validations(req, httpExec);
    const jwt = await validation.validateRequireJWT();
    if (jwt === null) {
        return false;
    }
    if (config.SERVER.VALIDATE_API_KEY && validation.validateRequireSecretApiKey() !== true) {
        return false;
    }
    const decision = await getPermissionService().check(jwt.role, OPENAPI_READ_PERMISSION);
    if (!decision.allowed) {
        httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
        return false;
    }
    return true;
}

let cached: { key: string; document: Promise<OpenApiDocument> } | null = null;
let published: { key: string; document: OpenApiDocument } | null = null;

/** The modules whose routes the document describes: the ones mounted and on right now. */
function documentedModules(): string[] {
    return routeRegistry.claimedModules().filter(name => !moduleRegistry.has(name) || moduleRegistry.isActive(name));
}

/** The document of [full] with only the operations (and tags) of [modules]. */
export function filterDocument(full: OpenApiDocument, modules: string[]): OpenApiDocument {
    const paths: OpenApiDocument["paths"] = {};
    for (const [route, operations] of Object.entries(full.paths)) {
        const kept = Object.fromEntries(Object.entries(operations).filter(([, operation]) => modules.includes(operation?.tags?.[0])));
        if (Object.keys(kept).length > 0) paths[route] = kept;
    }
    return { ...full, paths, tags: full.tags.filter(tag => modules.includes(tag.name)) };
}

/** The file npm run openapi wrote (OPENAPI.FILE), or null when it is not there or cannot be read. */
function publishedFile(): { file: string; mtime: number } | null {
    const file = resolveAppFile(ConfigManager.getInstance().getConfig().OPENAPI.FILE);
    try {
        return { file, mtime: fs.statSync(file).mtimeMs };
    } catch {
        return null;
    }
}

/**
 * The document the endpoint serves.
 *  - Development (SERVER.IS_DEBUGGING): built from the routes mounted now, once, and again when the
 *    modules that are on, the routes or the configuration it reads change.
 *  - Production: NEVER built. Building it runs every route up to its RequestHandlerBuilder, and in a live
 *    server that is not a risk worth taking. The file of npm run openapi is served, filtered to the
 *    modules that are on; null when the file is not there (the answer is a 404 that says how to make it).
 */
export function currentDocument(): Promise<OpenApiDocument | null> {
    const config = ConfigManager.getInstance().getConfig();
    const modules = documentedModules();
    if (!config.SERVER.IS_DEBUGGING) {
        const found = publishedFile();
        if (found === null) return Promise.resolve(null);
        const key = JSON.stringify([found.file, found.mtime, modules, routeRegistry.version]);
        if (published === null || published.key !== key) {
            published = { key, document: filterDocument(JSON.parse(fs.readFileSync(found.file, "utf8")), modules) };
        }
        return Promise.resolve(published.document);
    }
    const key = JSON.stringify([routeRegistry.version, modules, config.OPENAPI, config.COMPANY.NAME, config.COMPANY.BACKEND_HOST,
        config.SERVER.VALIDATE_API_KEY, config.HTTP_REQUEST]);
    if (cached === null || cached.key !== key) {
        cached = { key, document: buildOpenApiDocument({ modules }) };
    }
    return cached.document;
}
/**
 * Claims the routers of every registered module, on or off (npm run openapi documents the whole
 * application, not what one configuration turned on). Returns the modules that have routes.
 */
export function claimEveryModule(registry = moduleRegistry): string[] {
    const claimed: string[] = [];
    for (const definition of registry.list()) {
        if (!definition.routes) continue;
        routeRegistry.claim(definition.name, definition.routes());
        claimed.push(definition.name);
    }
    return claimed;
}

/** Forgets the document built (tests). */
export function forgetDocument(): void {
    cached = null;
    published = null;
}
