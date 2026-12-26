import { Response } from "express";
import { withTransaction, TransactionConflictError } from "tenshi/persistance/Transaction";
import type RequestHandler from "tenshi/generics/RequestHandler/RequestHandler";

/*
    The routes built with .transactional() (RequestHandlerBuilder): the whole work of the route is
    one database transaction.

        new RequestHandlerBuilder(res, req).setMethod("createOrder").isValidateRole("ORDER").transactional().build();

      - every GenericRepository used while the route runs joins the transaction (also the generic
        insert, update and delete of GenericController), and a withTransaction inside opens a savepoint;
      - the answer is kept until the end: when it is an error (status 400 or more) everything is
        rolled back and then the error is sent; when it is a success the transaction is committed
        first and only then the client gets its answer (never a "200" for something not saved);
      - a deadlock or a lock wait timeout runs the route again (DB.TRANSACTION_RETRIES times);
      - the events published by the route (entity.created, the audit...) wait for the commit.

    Keep these routes short and inside the database: no emails, uploads or HTTP calls to other
    services (they cannot be rolled back, and a retry would repeat them). Only JSON answers.
*/

/** Thrown inside the transaction when the route answered an error: it rolls everything back. */
class AnsweredWithError extends Error {
    constructor() {
        super("The route answered an error: its transaction is rolled back");
        this.name = "AnsweredWithError";
    }
}

/** One answer kept until the end of the transaction. */
interface KeptAnswer {
    send: () => unknown;
}

/**
 * Keeps the answers of [res] (json, send, end) instead of sending them, until release() or
 * flush(). The status code is kept as it was set.
 */
export function holdAnswers(res: Response) {
    const original = { json: res.json, send: res.send, end: res.end };
    let kept: KeptAnswer | null = null;
    const keep = (method: "json" | "send" | "end") => function (this: Response, ...args: any[]) {
        const status = res.statusCode;
        kept = { send: () => { res.status(status); return (original as any)[method].apply(res, args); } };
        return res;
    };
    res.json = keep("json") as any;
    res.send = keep("send") as any;
    res.end = keep("end") as any;
    return {
        /** The status of the answer kept (200 when nothing was answered yet) */
        status: () => res.statusCode,
        hasAnswer: () => kept !== null,
        /** Forgets the answer kept (a retry of the route) */
        reset: () => { kept = null; res.status(200); },
        /** Puts back the methods of [res] */
        release: () => { res.json = original.json; res.send = original.send; res.end = original.end; },
        /** Sends the answer kept (after release) */
        flush: () => kept?.send(),
    };
}

/**
 * Runs [work] (a route of a controller) as described at the top when [reqHandler] was built with
 * .transactional(); otherwise it just runs it. A route with a limit of the plan (spendQuota, returnQuota) settles it after the
 * transaction, so what was rolled back never counts.
 */
export async function runRequestTransaction<T>(reqHandler: RequestHandler, work: () => Promise<T>): Promise<T | undefined> {
    if ((reqHandler.getSpentQuota?.() ?? null) === null && (reqHandler.getReturnedQuota?.() ?? null) === null) {
        return runTransaction(reqHandler, work);
    }
    // Loaded here: the quotas reach the repositories, which load this file
    const { withRouteQuota } = require("tenshi/billing/RouteQuota");
    return withRouteQuota(reqHandler, () => runTransaction(reqHandler, work));
}

async function runTransaction<T>(reqHandler: RequestHandler, work: () => Promise<T>): Promise<T | undefined> {
    const options = reqHandler.getTransactional?.() ?? null;
    if (options === null) {
        return work();
    }
    const res = reqHandler.getResponse();
    const answers = holdAnswers(res);
    let result: T | undefined;
    try {
        await withTransaction(async () => {
            answers.reset();
            result = await work();
            if (answers.status() >= 400) {
                throw new AnsweredWithError();
            }
        }, { retries: options.retries });
    } catch (error) {
        answers.release();
        if (error instanceof AnsweredWithError) {
            // Rolled back: now the error the route answered
            answers.flush();
            return result;
        }
        // The commit failed, or the conflicts went on after every retry: nothing was saved
        const httpExec = res.locals.httpExec;
        const reason = error instanceof TransactionConflictError ? error : (error as Error);
        return httpExec ? httpExec.generalError(reason, reqHandler.getMethod(), "Transaction") : undefined;
    }
    answers.release();
    answers.flush();
    return result;
}
