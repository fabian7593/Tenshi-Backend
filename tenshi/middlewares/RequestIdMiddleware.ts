import { randomUUID } from 'crypto';
import { Request, Response, NextFunction } from 'express';

/*
    Gives every request an id (res.locals.requestId) and answers it in the X-Request-Id header.

    The audit rows and the events carry it, so all that one request did can be found together, and a
    client can quote it when it reports a problem. When the client (or a proxy in front of the app)
    already sends X-Request-Id with a safe value, that one is kept, so the same id follows the request
    through every service.
*/

export const REQUEST_ID_HEADER = 'x-request-id';

/** Letters, digits, "." "_" "-" and ":" only, 8 to 64 characters: never anything that could break a log line. */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{8,64}$/;

export default function RequestIdMiddleware(req: Request, res: Response, next: NextFunction) {
    const incoming = req.headers[REQUEST_ID_HEADER];
    const candidate = Array.isArray(incoming) ? incoming[0] : incoming;
    const requestId = typeof candidate === 'string' && SAFE_REQUEST_ID.test(candidate) ? candidate : randomUUID();

    res.locals.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    next();
}
