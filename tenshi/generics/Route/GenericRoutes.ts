/*
    Base class of the routes of an entity: mounts the generic CRUD (get, get_all, add, edit, delete)
    and lets a module add its own routes.
*/
import { Router, RequestHandler as ExpressHandler } from "express";
import { default as GenericController} from "tenshi/generics/Controller/GenericController";
import { requirePermission } from "tenshi/middlewares/RequirePermission";
import { noteRoute, noteRouter, RouteDescription } from "tenshi/openapi/RouteRegistry";

abstract class GenericRoutes {
    protected router: Router;
    private controller: GenericController;
    private routerName: string;

    constructor(controller: GenericController, routerName: string | null = null) {
        // Init Router
        this.router = Router();

        // Assign the controller
        this.controller = controller;

        if(routerName === null) {
            this.routerName = `/${this.controller.getEntityName()}`;
        }else {
            this.routerName = routerName;
        }
        
        // The name of the router, for the OpenAPI document (tenshi/openapi)
        noteRouter(this.router, this.routerName);

        // Init Routes method
        this.initializeRoutes();
    }

    /**
     * Optional: adds to the documentation (OpenAPI, Postman, TypeScript client) of a route what the
     * code cannot tell by itself: a summary, the schema of a body that no DTO describes, an example.
     * Call it inside initializeRoutes(); the routes without it are documented from what they declare.
     *
     *     this.describe("post", "/auth/login", { summary: "Log in", body: { type: "object", ... } });
     */
    protected describe(method: string, path: string, description: RouteDescription): void {
        noteRoute(this.router, method, path, description);
    }

    // Abstract method to init routes
    protected abstract initializeRoutes(): void;

    /**
     * A middleware that lets the request go on only when the role of the user has [permission]
     * (401 without JWT, 403 without the permission):
     *     this.router.get(`${this.getRouterName()}/report`, this.requirePermission("report.read"), handler);
     */
    protected requirePermission(permission: string): ExpressHandler {
        return requirePermission(permission);
    }

    public getRouter(): Router {
        return this.router;
    }

    public getController(): GenericController {
        return this.controller;
    }

    public getRouterName(): string {
        return this.routerName;
    }
}

export default GenericRoutes;
