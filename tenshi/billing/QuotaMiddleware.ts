import { Request, Response, NextFunction } from "express";
import HttpAction from "tenshi/helpers/HttpAction";
import { ConstMessagesJson } from "tenshi/consts/Const";
import { QuotaResult, QuotaService } from "tenshi/billing/QuotaService";
import { quotaExceededData } from "tenshi/errors/RefusalReasons";

/*
    A route that spends a quota of the plan of the user (put it after the JWT check: every route of
    the app has it unless it is public):

        this.router.post("/exports", requireQuota("exports_per_month", 1), handler);

    Allowed: the request goes on, with the headers
        X-Quota-Limit, X-Quota-Remaining, X-Quota-Reset (ISO date of the next period; absent when it never resets)
    Refused:
        402 Payment Required  when a better plan allows more ("upgrade your plan")
        429 Too Many Requests when no plan allows more (with Retry-After until the reset)
    Both carry data { reason: "quota_exceeded", metric, limit, resets_at } (resets_at: ISO date, null when it never resets).
    The quota is spent BEFORE the handler runs: when the work fails, give it back with
    QuotaService.releaseQuota. In a route built with RequestHandlerBuilder use .spendQuota(metric) instead: it is checked after the
    permission, counts every row of a bulk route and gives back by itself what was not saved (tenshi/billing/RouteQuota.ts).
*/

/** The headers of a quota answer. */
export function setQuotaHeaders(res: Response, result: QuotaResult): void {
    if (result.limit === null) return;
    res.setHeader("X-Quota-Limit", String(result.limit));
    res.setHeader("X-Quota-Remaining", String(result.remaining ?? 0));
    if (result.resetsAt) res.setHeader("X-Quota-Reset", result.resetsAt.toISOString());
}

/**
 * Answers a quota that was not allowed: 402 when a better plan allows more, else 429 (with Retry-After until it starts again). Both carry
 * data { reason: "quota_exceeded", metric, limit, resets_at } and [extra]: the screen branches on the status and the reason, never on the text.
 */
export function answerQuotaExceeded(res: Response, httpExec: HttpAction, result: QuotaResult, extra: object = {}): unknown {
    const data = { ...quotaExceededData(result), ...extra };
    if (result.upgradeAvailable) {
        return httpExec.dynamicErrorMessageDirectly("PAYMENT_REQUIRED", httpExec.messageOf("QUOTA_EXCEEDED_UPGRADE"), data);
    }
    if (result.resetsAt) {
        res.setHeader("Retry-After", String(Math.max(1, Math.ceil((result.resetsAt.getTime() - Date.now()) / 1000))));
    }
    return httpExec.dynamicErrorMessageDirectly("TOO_MANY_REQUESTS", httpExec.messageOf("QUOTA_EXCEEDED_WAIT"), data);
}

export function requireQuota(metric: string, amount: number = 1, service: QuotaService = new QuotaService()) {
    return async function quotaMiddleware(req: Request, res: Response, next: NextFunction) {
        const httpExec = new HttpAction(res);
        const userId = res.locals?.jwtData?.id;
        if (userId === undefined || userId === null) {
            return httpExec.unauthorizedError(ConstMessagesJson.INVALID_TOKEN);
        }
        let result: QuotaResult;
        try {
            result = await service.consumeQuota(String(userId), metric, amount);
        } catch (error) {
            return httpExec.generalError(error, "requireQuota", "QuotaMiddleware");
        }
        setQuotaHeaders(res, result);
        if (result.allowed) {
            res.locals.quota = result;
            return next();
        }
        return answerQuotaExceeded(res, httpExec, result);
    };
}
