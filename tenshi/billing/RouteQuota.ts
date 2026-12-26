import type { Response } from "express";
import HttpAction from "tenshi/helpers/HttpAction";
import { ConstMessagesJson } from "tenshi/consts/Const";
import type RequestHandler from "tenshi/generics/RequestHandler/RequestHandler";
import { holdAnswers } from "tenshi/generics/RequestHandler/RequestTransaction";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { outsideTransaction } from "tenshi/persistance/TransactionScope";
import { answerQuotaExceeded, setQuotaHeaders } from "tenshi/billing/QuotaMiddleware";
import { QuotaResult, getQuotaService } from "tenshi/billing/QuotaService";
import { insertLogBackend } from "tenshi/utils/logsUtils";

/*
    The limits of the plan in the routes of a table (npm run tenshi generate writes them from "planLimit" of the spec):

        new RequestHandlerBuilder(res, req)....spendQuota("orders_per_month")      POST /order/add and /order/add_multiple
        new RequestHandlerBuilder(res, req)....returnQuota("brands")               DELETE /brand/delete and POST /brand/delete_multiple

    spendQuota(metric)
      1. after the permission, one unit per row of the request is RESERVED (the length of the list in a bulk route), so two requests
         at once never both take the last one. More rows than what is left: nothing is saved, 402 (a better plan allows more) or 429,
         the answer of requireQuota plus how many were asked for and how many are left;
      2. when the route has answered, and before the client gets it, what was not saved is given back: every row when the answer is an
         error (a missing field, a repeated value, a transaction that was rolled back), the rows that failed in a bulk route.
      So the counter has exactly the rows that were saved.

    returnQuota(metric) is for the limits of what EXISTS ("brands", "projects": a name without a period): each row that is deleted gives
    its place back. A limit of a period ("orders_per_month") is never given back by deleting: it counts what was made.

    Who pays is the one of every limit: the company of the request (multi-tenant) or the person (single mode; for a deleted row, the person
    in its user_id, also when somebody else deletes it). While the module billing is off, or when the plan does not list the metric, there
    is no limit. Rows made or deleted by your own code, outside these routes, are yours to count (consumeQuota, releaseQuota).
*/

interface QuotaUse {
    metric: string;
    userId: string;
    rows: number;
    result: QuotaResult;
    done: boolean;
}

/** What the route tells while it works: how many rows it saved, and the rows it deleted (by id: a retry of the transaction is the same row). */
export interface RouteRows {
    saved?: number;
    deleted?: Map<unknown, any>;
}

const logged = (metric: string, userId: string) => (error: unknown) => insertLogBackend("spendQuota", "RouteQuota",
    `The quota "${metric}" could not be given back: ${error instanceof Error ? error.message : String(error)}`, 500, "ERROR", userId, null).catch(() => undefined);

/** Gives back what [res] reserved and did not save. Once; never throws. */
async function settleSpend(res: Response): Promise<void> {
    const use: QuotaUse | undefined = res.locals.quotaUse;
    if (use === undefined || use.done) return;
    use.done = true;
    const rows: RouteRows | undefined = res.locals.routeRows;
    const saved = res.statusCode >= 400 ? 0 : Math.min(use.rows, rows?.saved ?? use.rows);
    const unused = use.rows - saved;
    // Without a limit nothing was counted
    if (unused === 0 || use.result.limit === null) return;
    await outsideTransaction(() => getQuotaService().releaseQuota(use.userId, use.metric, unused)).catch(logged(use.metric, use.userId));
    if (!res.headersSent) setQuotaHeaders(res, { ...use.result, remaining: (use.result.remaining ?? 0) + unused });
}

/** Gives back the place of every row the route deleted. Never throws. */
async function settleDeleted(reqHandler: RequestHandler): Promise<void> {
    const metric = reqHandler.getReturnedQuota?.() ?? null;
    const res = reqHandler.getResponse();
    const deleted = (res.locals.routeRows as RouteRows | undefined)?.deleted;
    if (metric === null || deleted === undefined || deleted.size === 0 || res.statusCode >= 400 || !isModuleActive("billing")) return;
    const perPerson = new Map<string, number>();
    for (const row of deleted.values()) {
        const person = String(row?.user_id ?? res.locals.jwtData?.id ?? "");
        perPerson.set(person, (perPerson.get(person) ?? 0) + 1);
    }
    for (const [person, rows] of perPerson) {
        await outsideTransaction(() => getQuotaService().releaseQuota(person, metric, rows)).catch(logged(metric, person));
    }
}

/**
 * Reserves the quota of spendQuota(metric), after the permission. true: go on. Otherwise the request was already answered.
 * A transaction that runs the route again keeps the reservation of the first time.
 */
export async function startQuotaSpend(reqHandler: RequestHandler, httpExec: HttpAction): Promise<any> {
    const metric = reqHandler.getSpentQuota?.() ?? null;
    if (metric === null || !isModuleActive("billing")) return true;
    const res = reqHandler.getResponse();
    if (res.locals.quotaUse !== undefined) return true;
    const userId = res.locals.jwtData?.id;
    if (userId === undefined || userId === null) return httpExec.unauthorizedError(ConstMessagesJson.INVALID_TOKEN);

    const body = reqHandler.getRequest().body;
    const rows = Array.isArray(body) ? Math.max(1, body.length) : 1;
    // Outside the transaction of the route: the other requests see it at once
    const result = await outsideTransaction(() => getQuotaService().consumeQuota(String(userId), metric, rows));
    setQuotaHeaders(res, result);
    if (!result.allowed) return answerQuotaExceeded(res, httpExec, result, { requested: rows, remaining: result.remaining });
    res.locals.quotaUse = { metric, userId: String(userId), rows, result, done: false } satisfies QuotaUse;
    // A controller that does not go through runRequestTransaction: it is settled when the route answers
    const end = res.end as (...parts: unknown[]) => Response;
    if (typeof end === "function") {
        res.end = ((...parts: unknown[]) => {
            void settleSpend(res);
            return end.apply(res, parts);
        }) as Response["end"];
    }
    return true;
}

/** Runs [work], a route built with spendQuota or returnQuota, and settles its quota before the client gets the answer. */
export async function withRouteQuota<T>(reqHandler: RequestHandler, work: () => Promise<T>): Promise<T> {
    const res = reqHandler.getResponse();
    const answers = holdAnswers(res);
    let failed = true;
    try {
        const result = await work();
        failed = !answers.hasAnswer();
        return result;
    } finally {
        // Nothing was answered: whatever the route reserved is given back, like in an error
        if (failed && res.statusCode < 400 && res.locals.quotaUse !== undefined) res.locals.routeRows = { saved: 0 };
        await settleSpend(res);
        await settleDeleted(reqHandler);
        answers.release();
        answers.flush();
    }
}
