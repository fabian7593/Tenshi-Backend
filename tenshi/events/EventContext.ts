import { Response } from "express";
import { EventContext } from "tenshi/events/TenshiEvents";

/**
 * The context of an event published during a request: the user of the JWT, the client IP and the
 * request id, as StartMiddleware and RequestIdMiddleware left them in res.locals.
 *
 * @param res - The Express response of the request (reqHandler.getResponse()).
 * @param actorId - Who acted, when the request has no JWT yet (a login: the user that logs in).
 */
export function eventContextOf(res: Response | null | undefined, actorId: string | number | null = null): EventContext {
    const locals: any = res?.locals ?? {};
    const jwtId = locals.jwtData?.id;
    const id = jwtId !== undefined && jwtId !== null ? jwtId : actorId;
    const context: EventContext = {
        actorId: id === undefined || id === null ? null : String(id),
        actorRole: typeof locals.jwtData?.role === "string" ? locals.jwtData.role : null,
        ipAddress: typeof locals.ipAddress === "string" ? locals.ipAddress : null,
        requestId: typeof locals.requestId === "string" ? locals.requestId : null,
    };
    // The API key of the request (its id, never its value)
    if (typeof locals.apiKeyId === "string" && locals.apiKeyId !== "") {
        context.apiKeyId = locals.apiKeyId;
    }
    // The active organization (multi-tenant), only when the token has one
    if (typeof locals.jwtData?.org === "string" && locals.jwtData.org !== "") {
        context.organizationId = locals.jwtData.org;
    }
    // A support visit: every audit row of the request says it (via support and the visit)
    const support = locals.jwtData?.sup;
    if (support && typeof support.v === "string" && (support.m === "read" || support.m === "write")) {
        context.support = { visitId: support.v, mode: support.m };
    }
    return context;
}

/** The context of something the system does on its own (a job, a startup task). */
export function systemContext(): EventContext {
    return { actorId: null, actorRole: null, ipAddress: null, requestId: null };
}
