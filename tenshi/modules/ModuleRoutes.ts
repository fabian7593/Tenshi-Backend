import { Express, NextFunction, Request, Response, Router } from "express";
import HttpAction from "tenshi/helpers/HttpAction";
import { ConstMessagesJson, ConstStatusJson } from "tenshi/consts/Const";
import { getMessage } from "tenshi/utils/jsonUtils";
import { ModuleRegistry, moduleRegistry } from "tenshi/modules/ModuleRegistry";
import { RouterSource } from "tenshi/modules/defineModule";
import { routeRegistry } from "tenshi/openapi/RouteRegistry";

/*
    The routes of the modules on the Express app.

    Every router of a loaded module is mounted behind a small gate that reads MODULES on every
    request: while the module is off, a request for one of its routes answers 404 with the message of
    the module (what to set to turn it on), and any other request goes on to the next router. Turning
    a module off or on again needs no restart.
*/

/** The Express Router of [source] (a GenericRoutes or a Router). */
export function toRouter(source: RouterSource): Router {
    return typeof (source as any).getRouter === "function" ? (source as any).getRouter() : (source as Router);
}

/** Whether one of the routes of [router] answers [method] [path] (only its own routes, not its middlewares). */
export function routerHandles(router: Router, method: string, path: string): boolean {
    const stack: any[] = (router as any)?.stack ?? [];
    const lower = String(method ?? "get").toLowerCase();
    return stack.some(layer => {
        if (!layer?.route || typeof layer.match !== "function") return false;
        try {
            return Boolean(layer.match(path)) && (typeof layer.route._handlesMethod !== "function" || layer.route._handlesMethod(lower));
        } catch {
            return false;
        }
    });
}

/** The text answered while [moduleName] is off: its own message, or the general one with its name. */
function disabledText(moduleName: string, messageKey: string | undefined): string {
    if (messageKey) return getMessage(messageKey);
    return getMessage(ConstMessagesJson.MODULE_DISABLED).split("{module}").join(moduleName);
}

/** [router] behind the gate of [moduleName] (see the comment at the top). */
export function gatedRouter(moduleName: string, router: Router, registry: ModuleRegistry = moduleRegistry,
                            messageKey?: string) {
    const moduleGate = function moduleGate(req: Request, res: Response, next: NextFunction) {
        if (registry.isActive(moduleName)) {
            return router(req, res, next);
        }
        if (routerHandles(router, req.method, req.path)) {
            return new HttpAction(res).dynamicErrorMessageDirectly(ConstStatusJson.NOT_FOUND, disabledText(moduleName, messageKey));
        }
        return next();
    };
    // The routes of the router stay visible through the gate (the public routes of
    // HTTP_REQUEST.REQUEST_WITHOUT_JWT are found by walking them, see PublicRoutes.ts)
    (moduleGate as any).stack = (router as any).stack;
    return moduleGate;
}

/**
 * Mounts the routers of the loaded modules on [app], in the order the modules were registered.
 * [beforeSecurity] true = only the modules that are mounted before the security middlewares (health);
 * false = every other one.
 */
export function mountModuleRoutes(app: Express, beforeSecurity: boolean, registry: ModuleRegistry = moduleRegistry): string[] {
    const mounted: string[] = [];
    for (const definition of registry.list()) {
        if (!definition.routes || Boolean(definition.mountsBeforeSecurity) !== beforeSecurity) continue;
        if (!registry.isLoaded(definition.name)) continue;
        const sources = definition.routes();
        for (const source of sources) {
            app.use(gatedRouter(definition.name, toRouter(source), registry, definition.disabledMessage));
        }
        // The OpenAPI document describes the routers the app really mounted (tenshi/openapi)
        routeRegistry.claim(definition.name, sources);
        mounted.push(definition.name);
    }
    return mounted;
}
