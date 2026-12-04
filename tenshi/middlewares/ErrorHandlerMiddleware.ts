import { Request, Response, NextFunction } from 'express';
import HttpAction from 'tenshi/helpers/HttpAction';
import { fieldError } from 'tenshi/errors/FieldErrors';
import { maskUrlSecrets } from 'tenshi/utils/httpUtils';
import { ConstMessagesJson } from 'tenshi/consts/Const';

/**
 * ErrorHandlerMiddleware — global error handler (register it after every route).
 *
 * It catches the errors passed with next(error) or thrown inside a handler wrapped with
 * asyncWrapper(). The client gets the standard error envelope with a generic message and an
 * error reference; the technical text goes only to the server log (HttpAction.generalError).
 *
 * Express identifies error-handling middleware by its 4 parameters: do not remove any.
 */
export default async function ErrorHandlerMiddleware(
    err: any,
    req: Request,
    res: Response,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    next: NextFunction
) {
    try {
        const httpExec = new HttpAction(res);

        // A body that is not valid JSON (or is too large) is the client's mistake: 400, not 500
        if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large' || err instanceof SyntaxError) {
            return httpExec.validationError(ConstMessagesJson.INVALID_BODY_REQUEST, [fieldError("body", err?.type === "entity.too.large" ? "too_long" : "format")]);
        }

        const route = maskUrlSecrets(req.path ?? 'UNKNOWN_ROUTE');
        return await httpExec.generalError(err, `${req.method ?? 'UNKNOWN_METHOD'} ${route}`, 'ErrorHandlerMiddleware');
    } catch {
        // Last resort: if even the error handler fails, answer a plain 500 so the request does not hang
        if (!res.headersSent) {
            res.status(500).json({ error: 'Internal Server Error' });
        }
    }
}


/**
 * asyncWrapper — wraps an async route handler so a rejected promise reaches ErrorHandlerMiddleware
 * instead of becoming an unhandled rejection.
 *
 *   router.get('/example', asyncWrapper(async (req, res) => { ... }));
 *
 * The generic controllers already catch their errors; this is for new routes.
 */
export function asyncWrapper(
    fn: (req: Request, res: Response, next: NextFunction) => Promise<any>
) {
    return (req: Request, res: Response, next: NextFunction) => {
        Promise.resolve(fn(req, res, next)).catch(next);
    };
}
