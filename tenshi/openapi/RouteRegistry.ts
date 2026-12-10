import type { Router } from "express";
import type { RouterSource } from "tenshi/modules/defineModule";
import type { ListSpec } from "tenshi/generics/ListQuery";

/*
    The registry of routes: where the OpenAPI document gets its information.

      - GenericRoutes (every router of Tenshi) tells it its name and what a route says about itself
        with describe();
      - the modules (defineModule, mounted by tenshi/modules/ModuleRoutes.ts) claim their routers, so
        every route has the name and description of its module as tag;
      - RequestHandlerBuilder tells it what each route declares (permission, required fields, DTO,
        filters) through the probe (RouteProbe.ts).

    The existing routes need no rewriting: the registry reads the Express routers and probes them.
*/

/** A JSON Schema fragment (OpenAPI 3.1 uses JSON Schema 2020-12). */
export type JsonSchema = Record<string, any>;

/** What a route can add to its own documentation with GenericRoutes.describe(). Everything is optional. */
export interface RouteDescription {
    summary?: string;
    description?: string;
    /** The JSON object the body must be (replaces what the DTO says) */
    body?: JsonSchema;
    /** Query parameters by name (replaces the ones found by the probe) */
    query?: Record<string, JsonSchema>;
    /** Names of the parameters of `query` that are required (the others are optional) */
    queryRequired?: string[];
    /** The schema of the parameters of the path by name (":id" is a text without it). A name of the path never goes in `query` too */
    path?: Record<string, JsonSchema>;
    /** true = the route answers one page of a list: the document shows ?page and ?size and the pagination block (a generic getAll has them already) */
    paged?: boolean;
    /** Answers of an error the builder cannot know by itself (402: the plan has no seat left), besides the usual ones */
    errors?: number[];
    /** The schema of "data" in the answer (replaces the DTO) */
    response?: JsonSchema;
    /** A route that answers a file instead of the JSON envelope (a PDF): its media type, "application/pdf". The 200 is then that file (binary). */
    responseContentType?: string;
    /** The list convention of a route that answers its own list (sort, order, q, filters): the document shows its parameters */
    list?: ListSpec;
    /** Postman and the client use this as the example body */
    example?: unknown;
    /** The example of the "data" of the answer (the mock servers and the contract tests of a client use it) */
    responseExample?: unknown;
    /** true = the route still works but will be removed (the operation is marked deprecated) */
    deprecated?: boolean;
    /** The media type of the body (default "application/json"; "multipart/form-data" for a file) */
    contentType?: string;
    /**
     * true = the route reads no body at all (a POST that acts on the id of the path, such as a cancel): the operation has no requestBody.
     * Without it a POST, PUT or PATCH that says nothing about its body is documented with a generic object, which the contract test refuses.
     */
    noBody?: boolean;
    /** Headers the route reads besides the security ones ("Idempotency-Key"). Required unless it says false */
    headers?: Record<string, HeaderDescription>;
    /** 2.1p.2: the action whose price in credits a route with the middleware spendCredits(code) charges (the document adds the 402) */
    creditAction?: string;
}

/** A header of a route (see RouteDescription.headers). */
export interface HeaderDescription {
    description?: string;
    required?: boolean;
    schema?: JsonSchema;
    /** The value Postman sends ("{{idempotency_key}}") */
    example?: string;
}

/** What GenericRoutes tells about one router. */
interface RouterNote {
    name: string;
    descriptions: Map<string, RouteDescription>;
}

const notes = new WeakMap<object, RouterNote>();

/** The key of a route in the descriptions: "post /auth/login". */
export function routeKey(method: string, path: string): string {
    return `${method.toLowerCase()} ${path}`;
}

/** Called by the constructor of GenericRoutes: the name of the router ("/udc"). */
export function noteRouter(router: Router, name: string): void {
    const existing = notes.get(router);
    if (existing) {
        existing.name = name;
    } else {
        notes.set(router, { name, descriptions: new Map() });
    }
}

/** Called by GenericRoutes.describe(): what a route says about itself. */
export function noteRoute(router: Router, method: string, path: string, description: RouteDescription): void {
    if (!notes.has(router)) {
        noteRouter(router, "");
    }
    notes.get(router)!.descriptions.set(routeKey(method, path), description);
}

/** One route of an Express router, as the registry sees it. */
export interface RegisteredRoute {
    /** The module that mounts it (the tag of the operation) */
    module: string;
    /** "get", "post"... */
    method: string;
    /** The path as the code wrote it ("/payments/:id/refund") */
    path: string;
    /** The Express handlers of the route, in order (middlewares first) */
    handlers: Function[];
    /** The name of its router ("/payments") */
    routerName: string;
    description: RouteDescription | null;
}

/** The module name of the routers that are not claimed by a module (createApp({ routes })). */
export const APPLICATION_TAG = "application";

function routerOf(source: RouterSource): Router {
    return typeof (source as any).getRouter === "function" ? (source as any).getRouter() : (source as Router);
}

export class RouteRegistry {
    private readonly claims = new Map<string, RouterSource[]>();
    /** Changes whenever the claimed routers change (a cache of the document knows when it is old) */
    version = 0;

    /** A module says which routers it mounts (a module that claims again replaces its routers). */
    claim(moduleName: string, sources: RouterSource[]): void {
        this.claims.set(moduleName, [...sources]);
        this.version++;
    }

    /** The modules that claimed routers, in the order they claimed them. */
    claimedModules(): string[] {
        return [...this.claims.keys()];
    }

    /** Forgets every claim (tests). */
    clear(): void {
        this.claims.clear();
        this.version++;
    }

    /**
     * The routes of the routers claimed by [modules] (every claimed module by default), in the order
     * of the modules and of the code.
     */
    routes(modules: string[] = this.claimedModules()): RegisteredRoute[] {
        const result: RegisteredRoute[] = [];
        for (const moduleName of modules) {
            for (const source of this.claims.get(moduleName) ?? []) {
                const router = routerOf(source);
                const note = notes.get(router);
                for (const layer of (router as any).stack ?? []) {
                    if (!layer?.route || typeof layer.route.path !== "string") continue;
                    const handlers: Function[] = (layer.route.stack ?? []).map((item: any) => item.handle);
                    for (const method of Object.keys(layer.route.methods ?? {})) {
                        if (!layer.route.methods[method]) continue;
                        result.push({
                            module: moduleName,
                            method,
                            path: layer.route.path,
                            handlers,
                            routerName: note?.name ?? "",
                            description: note?.descriptions.get(routeKey(method, layer.route.path)) ?? null,
                        });
                    }
                }
            }
        }
        return result;
    }
}

/** The header of the routes that must not repeat their effect (payments, refunds, credits): see RouteDescription.headers. */
export const IDEMPOTENCY_KEY_HEADERS: Record<string, HeaderDescription> = {
    "Idempotency-Key": {
        description: "Required: a new value per operation (a UUID). The same key again answers the first result; the same key with another body answers 422.",
        example: "{{idempotency_key}}",
    },
};

/** The registry of the application. */
export const routeRegistry = new RouteRegistry();

/** The middlewares that name a permission (requirePermission) carry it here. */
export const PERMISSION_TAG = "tenshiPermission";

/** The permission some middleware of [handlers] checks (requirePermission("x.y")), or null. */
export function permissionOfHandlers(handlers: Function[]): string | null {
    for (const handler of handlers) {
        const permission = (handler as any)?.[PERMISSION_TAG];
        if (typeof permission === "string") return permission;
    }
    return null;
}
