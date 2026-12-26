import { ConstFunctions } from "tenshi/consts/Const";
import { legacyPermissionKey } from "tenshi/rbac/PermissionCatalog";
import { ProbeField, probeRoute } from "tenshi/openapi/RouteProbe";
import type { ListSpec } from "tenshi/generics/ListQuery";
import { permissionOfHandlers, RegisteredRoute, RouteDescription } from "tenshi/openapi/RouteRegistry";

/*
    From the routes of the registry to what the OpenAPI document needs about each one: the permission,
    the fields of the body and of the query, the entity of its DTO. Everything comes from what the
    route declares (RouteProbe.ts); nothing is written twice.
*/

/** What the body of a route looks like, when the controller it calls says so. */
export type BodyShape = "object" | "list" | "ids" | "ids_and_fields";

export interface DocumentedRoute {
    module: string;
    /** "get", "post"... */
    method: string;
    /** The path as the code wrote it ("/payments/:id") */
    path: string;
    pathParams: string[];
    /** The key of a permission the route checks by name (requirePermission), or the one its role module and controller call give */
    permission: string | null;
    /** The module of isValidateRole ("PAYMENT"): the permission is "<module>.<action>" */
    roleModule: string | null;
    /** CREATE, UPDATE, DELETE, GET_ALL or GET_BY_ID, when the generic controller method says it */
    action: string | null;
    requiredFields: string[];
    /** Body fields that follow a rule of regex.json (setRegexValidation): the field and the key of the rule */
    regexFields: Record<string, string>;
    bodyFields: string[];
    bodyShape: BodyShape;
    queryFields: string[];
    /** Takes "id" in the query (single get, update and delete of the generic controller) */
    idInQuery: boolean;
    /** A list: it takes page and size */
    paged: boolean;
    /** The entity class the DTO of the route builds (null = the route has no DTO) */
    entity: Function | null;
    /** The fields the DTO answers for an entity (null = unknown) */
    responseFields: string[] | null;
    credits: number | null;
    /** 2.1p.2: the action whose price in credits the route charges (spendCredits of the builder, or describe({ creditAction })), or null */
    creditAction: string | null;
    /** The limit of the plan the rows of the route count against (spendQuota of the builder), or null */
    planLimit: string | null;
    /** The sort, search and filters the list allows (setListQuery, or describe({ list })), or null */
    listSpec: ListSpec | null;
    transactional: boolean;
    /** false = the route does something before building its handler: only its method and path are known */
    probed: boolean;
    description: RouteDescription | null;
}

/** The generic controller method a route calls, as its source says ("getController().getById(handler)"). */
const CONTROLLER_CALL = /\.(insertMultiple|updateMultipleByIds|updateMultiple|deleteMultiple|insert|update|delete|getById|getAll)\s*\(/;

const ACTION_OF_CALL: Record<string, string> = {
    insert: ConstFunctions.CREATE, insertMultiple: ConstFunctions.CREATE,
    update: ConstFunctions.UPDATE, updateMultiple: ConstFunctions.UPDATE, updateMultipleByIds: ConstFunctions.UPDATE,
    delete: ConstFunctions.DELETE, deleteMultiple: ConstFunctions.DELETE,
    getById: ConstFunctions.GET_BY_ID, getAll: ConstFunctions.GET_ALL,
};

const SHAPE_OF_CALL: Record<string, BodyShape> = {
    insertMultiple: "list", updateMultiple: "list", updateMultipleByIds: "ids_and_fields", deleteMultiple: "ids",
};

/** The names of the parameters of an Express path ("/a/:id/b/:name" -> ["id", "name"]). */
export function pathParamsOf(path: string): string[] {
    return [...path.matchAll(/:([A-Za-z0-9_]+)/g)].map(match => match[1]);
}

/** The first thing a function written for Express calls on a generic controller ("insert", "getAll"...), or null. */
function controllerCallOf(handler: Function): string | null {
    const match = CONTROLLER_CALL.exec(Function.prototype.toString.call(handler));
    return match ? match[1] : null;
}

/** What the DTO of the route says: the entity it builds, the fields it reads and the fields it answers. */
function readAdapter(adapter: any, route: RegisteredRoute, bodyFields: Set<string>): {
    entity: Function | null; responseFields: string[] | null; bodyFields: string[];
} {
    if (!adapter || typeof adapter.entityFromPostBody !== "function") {
        return { entity: null, responseFields: null, bodyFields: [] };
    }
    const writes = ["post", "put", "patch"].includes(route.method);
    const before = new Set(bodyFields);
    let entity: Function | null = null;
    try {
        const built = (writes && route.method !== "post" && typeof adapter.entityFromPutBody === "function")
            ? adapter.entityFromPutBody() : adapter.entityFromPostBody();
        entity = built && typeof built === "object" && typeof built.constructor === "function" && built.constructor !== Object
            ? built.constructor : null;
    } catch {
        entity = null;
    }
    const read = writes ? [...bodyFields].filter(field => !before.has(field)) : [];
    let responseFields: string[] | null = null;
    if (entity !== null) {
        try {
            const answer = adapter.entityToResponse(new (entity as any)());
            responseFields = answer && typeof answer === "object" && !Array.isArray(answer) ? Object.keys(answer) : null;
        } catch {
            responseFields = null;
        }
    }
    return { entity, responseFields, bodyFields: read };
}

/** Probes one route of the registry. */
export async function documentRoute(route: RegisteredRoute): Promise<DocumentedRoute> {
    const handlers = route.handlers;
    const last = handlers[handlers.length - 1];
    const outcome = typeof last === "function" ? await probeRoute(last as any, route) : null;
    const built = outcome?.handler ?? null;
    const call = typeof last === "function" ? controllerCallOf(last) : null;

    const named = permissionOfHandlers(handlers);
    const roleModule = built && built.getRoleValidation() ? built.getModule() : null;
    const action = call !== null ? ACTION_OF_CALL[call] : null;
    const fromBuilder = built ? built.getRequiredPermission() : null;

    const requiredFields = built
        ? ((built.getRequiredFieldsList() ?? []) as unknown[]).filter((item): item is ProbeField => item instanceof ProbeField).map(item => item.field)
        : [];
    const regexFields: Record<string, string> = {};
    for (const [regexKey, value] of ((built?.getRegexValidatorList() ?? []) as unknown[][])) {
        if (value instanceof ProbeField) regexFields[value.field] = String(regexKey);
    }
    const adapter = built ? readAdapter(built.getAdapter(), route, outcome!.bodyFields) : { entity: null, responseFields: null, bodyFields: [] };
    // "ids" of the bulk routes is the list of rows, not a field of the entity
    const bodyShape: BodyShape = call !== null && SHAPE_OF_CALL[call] ? SHAPE_OF_CALL[call] : "object";
    const isField = (field: string) => !(field === "ids" && (bodyShape === "ids" || bodyShape === "ids_and_fields"));
    // A field with a regex rule was read before the DTO: it is a field of the body too
    const bodyFields = [...new Set([...requiredFields, ...Object.keys(regexFields), ...adapter.bodyFields])].filter(isField);

    return {
        module: route.module,
        method: route.method,
        path: route.path,
        pathParams: pathParamsOf(route.path),
        permission: named ?? fromBuilder ?? (roleModule !== null && action !== null ? legacyPermissionKey(roleModule, action) : null),
        roleModule,
        action,
        requiredFields: requiredFields.filter(isField),
        regexFields,
        bodyFields,
        bodyShape,
        queryFields: outcome ? [...outcome.queryFields] : [],
        // An id in the path ("/webhooks/endpoints/:id") is never asked for again in the query
        idInQuery: (call === "getById" || call === "update" || call === "delete") && !pathParamsOf(route.path).includes("id"),
        paged: call === "getAll" || route.description?.paged === true,
        entity: adapter.entity,
        responseFields: adapter.responseFields,
        credits: built ? built.getRequiredCredits() : null,
        creditAction: (built ? built.getCreditAction() : null) ?? route.description?.creditAction ?? null,
        planLimit: built ? built.getSpentQuota() : null,
        listSpec: (built ? built.getListSpec() : null) ?? route.description?.list ?? null,
        transactional: built ? built.getTransactional() !== null : false,
        probed: built !== null,
        description: route.description,
    };
}

/** Probes every route (one after the other: a probe is cheap and nothing runs in parallel). */
export async function collectRoutes(routes: RegisteredRoute[]): Promise<DocumentedRoute[]> {
    const documented: DocumentedRoute[] = [];
    for (const route of routes) {
        documented.push(await documentRoute(route));
    }
    return documented;
}
