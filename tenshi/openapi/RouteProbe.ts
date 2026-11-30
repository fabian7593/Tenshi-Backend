import { AsyncLocalStorage } from "async_hooks";
import type { RequestHandler as ExpressHandler } from "express";
import type RequestHandler from "tenshi/generics/RequestHandler/RequestHandler";

/*
    The probe: how Tenshi learns what a route declares without writing it twice.

    Every route of Tenshi starts the same way: it builds a RequestHandler with RequestHandlerBuilder
    (permission, required fields, DTO, filters) and only then calls the controller. To document a
    route, the OpenAPI generator runs its Express handler with a made-up request while a probe is on:
    RequestHandlerBuilder.build() sees the probe and throws ProbeStop with the RequestHandler it just
    built. Nothing after build() runs (no controller, no service, no database).

    The made-up request answers every body field with a ProbeField (so setRequiredFiles([req.body.code])
    tells which fields are required) and remembers the name of every body field and query parameter the
    code reads.
*/

/** What a route read from the body: the value says which field it was ("code" for req.body.code). */
export class ProbeField {
    constructor(public readonly field: string) {}

    toString(): string {
        return this.field;
    }
}

/** Thrown by RequestHandlerBuilder.build() while a probe is on: carries the handler the route built. */
export class ProbeStop extends Error {
    constructor(public readonly handler: RequestHandler) {
        super("probe stop");
        this.name = "ProbeStop";
    }
}

interface ProbeState {
    bodyFields: Set<string>;
    queryFields: Set<string>;
}

const probeStorage = new AsyncLocalStorage<ProbeState>();

/** A route handler marked with noProbe() is never run by the probe (it does real work before anything is declared). */
const NO_PROBE = "tenshiNoProbe";

/** Marks [handler] so the OpenAPI generator documents its route by method and path only, without running it. */
export function noProbe<T extends Function>(handler: T): T {
    (handler as any)[NO_PROBE] = true;
    return handler;
}

/** Whether the code runs inside probeRoute(). */
export function isProbing(): boolean {
    return probeStorage.getStore() !== undefined;
}

/** Thrown by the doors to the database and to the network while a probe is on. */
export class ProbeBlockedError extends Error {
    constructor(what: string) {
        super(`${what} is not available while the OpenAPI generator probes a route`);
        this.name = "ProbeBlockedError";
    }
}

/**
 * Called first by everything that reaches the database or the network (the connection, the
 * transactions, the HTTP clients of the providers, the email). A route that does real work before
 * building its RequestHandler is stopped there, so a probe never writes or sends anything (also a
 * handler that is still running after the probe gave up: it keeps its probe context).
 */
export function assertNotProbing(what: string): void {
    if (isProbing()) {
        throw new ProbeBlockedError(what);
    }
}

/** Called by RequestHandlerBuilder.build(): stops the route there when a probe is on. */
export function stopProbe(handler: RequestHandler): void {
    if (isProbing()) {
        throw new ProbeStop(handler);
    }
}

/** An object that answers every property and remembers its name (symbols and "then" are never answered). */
function recorder(into: Set<string>, answer: (key: string) => unknown): any {
    return new Proxy({}, {
        get: (_target, key) => {
            if (typeof key !== "string" || key === "then" || key === "toJSON") return undefined;
            into.add(key);
            return answer(key);
        },
        has: () => false,
        ownKeys: () => [],
    });
}

/** What a probed route declared. */
export interface ProbeOutcome {
    /** The RequestHandler the route built (null when the route never built one) */
    handler: RequestHandler | null;
    /** Body fields the route (and, after the caller asks the DTO, the DTO) read */
    bodyFields: Set<string>;
    /** Query parameters the route read while it built the handler */
    queryFields: Set<string>;
    /** The request the handler was built with: the DTO of the route keeps it, so reading it records more fields */
    request: any;
}

const PROBE_TIMEOUT_MS = 1000;

/**
 * Runs [handler] (the last handler of an Express route) with a made-up request until it builds its
 * RequestHandler. Errors other than the stop mean the route does something else first: the outcome
 * then has no handler and the route is documented only by its method and path.
 */
export async function probeRoute(handler: ExpressHandler, route: { method: string; path: string }): Promise<ProbeOutcome> {
    const state: ProbeState = { bodyFields: new Set(), queryFields: new Set() };
    if ((handler as any)[NO_PROBE] === true) {
        return { handler: null, bodyFields: state.bodyFields, queryFields: state.queryFields, request: null };
    }
    const locals: Record<string, unknown> = {};
    // Every call on the response answers the response itself, so "res.status(200).json(...)" does nothing
    const response: any = new Proxy(function () { /* the made-up response */ }, {
        get: (_target, key) => (key === "locals" ? locals : key === "headersSent" ? false : key === "then" ? undefined : response),
        apply: () => response,
    });
    const request: any = {
        method: route.method.toUpperCase(),
        path: route.path,
        originalUrl: route.path,
        url: route.path,
        headers: {},
        body: recorder(state.bodyFields, key => new ProbeField(key)),
        query: recorder(state.queryFields, () => undefined),
        params: recorder(new Set(), () => "1"),
        get: () => undefined,
        header: () => undefined,
        ip: "127.0.0.1",
    };

    let built: RequestHandler | null = null;
    const run = probeStorage.run(state, async () => {
        try {
            await handler(request, response, () => undefined);
        } catch (error) {
            if (error instanceof ProbeStop) {
                built = error.handler;
            }
            // Any other error: the route does something before building its handler; nothing to learn
        }
    });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>(resolve => { timer = setTimeout(resolve, PROBE_TIMEOUT_MS); });
    await Promise.race([run, timeout]);
    if (timer) clearTimeout(timer);

    return { handler: built, bodyFields: state.bodyFields, queryFields: state.queryFields, request };
}
