import { Request, Response, NextFunction, RequestHandler as ExpressHandler } from "express";
import HttpAction from "tenshi/helpers/HttpAction";
import { ConstMessagesJson, ConstStatusJson } from "tenshi/consts/Const";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { outsideTransaction } from "tenshi/persistance/TransactionScope";
import { insertLogBackend } from "tenshi/utils/logsUtils";
import { creditCapData, insufficientCreditsData } from "tenshi/errors/RefusalReasons";
import { creditService } from "tenshi/credits/CreditService";
import { creditOwnerOf } from "tenshi/credits/CreditOwner";
import { CreditError } from "tenshi/credits/CreditErrors";
import { priceOfAction } from "tenshi/credits/CreditActions";

/*
    Phase 2.1p.2: spendCredits(code) charges the price of an action declared with declareCreditAction (tenshi/credits/CreditActions.ts)
    from the credits of the owner (the user, or the active organization in multi-tenant mode). It goes after StartMiddleware (the JWT):

        this.router.post("/reports/export", spendCredits("export_pdf"), handler);

    or, in a route built with RequestHandlerBuilder, .spendCredits("export_pdf") (checked after the permission, like requireCredits).

      before the action   the price in use is RESERVED (a hold in the wallet, its own transaction: two requests at once never both
                          pass with credits for one). Not enough: 402 with data { reason: "insufficient_credits", action,
                          credits (what it costs), available (what the owner has) }. 3.1.5: a monthly cap of the owner that
                          would be passed is a 402 too, with data { reason: "credit_cap", cap, source, limit, used, resets_at, action, credits }.
      the answer is < 400 the reservation is charged (a "consume" row of the ledger with reference "action:<code>" and the name of the action)
      the answer is >= 400: the reservation is released (nothing is charged)

    What is charged is the WORK, not the connection (2.1v): it is decided when the route answers (res.end). A person who closes the page
    while the work runs pays it when it ends well (it was done, and paid to whoever did it), and gets the credits back when it fails.

    An action the platform turned off (is_active false) or that costs 0 is FREE: nothing is reserved nor charged. While the module
    credits is off nothing is required either. A code that was never declared is a mistake of the code: 500 (it fails closed).
    A reservation that is never settled (the route never answered, the process died) is freed by the job tenshi:credits after CREDITS.RESERVATION_MINUTES.
*/

/** What happened before the action: "free" (nothing reserved) or "reserved" (charged or released when the route answers). */
export type CreditSpendStart = "free" | "reserved";

/**
 * Reserves the price of [code] for the owner of [userId] and charges it, or releases it, when the route answers [res] (see the top).
 * Throws CreditError "insufficient_credits" when the owner has not enough, and an Error when [code] was never declared.
 */
export async function startCreditSpend(res: Response, userId: string, code: string): Promise<CreditSpendStart> {
    if (!isModuleActive("credits")) return "free";
    const price = await priceOfAction(code);
    if (price === null) throw new Error(`spendCredits("${code.slice(0, 100)}"): the action was never declared (declareCreditAction)`);
    if (!price.active || price.credits <= 0) return "free";
    const owner = creditOwnerOf(userId);
    if (owner === null) throw new CreditError("insufficient_credits", "There is no wallet to charge this action to").withAvailable(0);
    // Its own transaction: the hold is visible to the other requests at once, and the work of the route can never roll it back
    const reservation = await outsideTransaction(() => creditService().reserve(owner, price.credits, `action:${code}`, null, userId));
    let done = false;
    const end = (charge: boolean) => {
        if (done) return;
        done = true;
        const work = async (): Promise<unknown> => charge
            ? creditService().settle(reservation.id, price.credits, price.name, `action:${code}`)
            : creditService().release(reservation.id, "released");
        // The answer does not wait for it: a failure here is logged (the job frees a hold that is never closed)
        void outsideTransaction(work).catch((error: unknown) => insertLogBackend("spendCredits", "SpendCredits",
            `The reservation ${reservation.id} of the action ${code} could not be ${charge ? "charged" : "released"}: ${error instanceof Error ? error.message : String(error)}`,
            500, "ERROR", userId, null).catch(() => undefined));
    };
    // Node calls "finish" only when the person is still there: the answer of the route is what says how the work went
    const send = res.end as (...parts: unknown[]) => Response;
    res.end = ((...parts: unknown[]) => {
        end(res.statusCode < 400);
        return send.apply(res, parts);
    }) as Response["end"];
    res.locals.creditSpend = { action: code, credits: price.credits, reservationId: reservation.id, release: () => end(false) };
    return "reserved";
}

/**
 * 3.1.21: releases now the reservation of startCreditSpend on [res] (nothing is charged, whatever the route answers): for work the
 * route did not do after all, such as a search of the web for a question the rules of the AI stopped. Nothing without one.
 */
export function releaseCreditSpend(res: Response): void {
    const release = res.locals.creditSpend?.release;
    if (typeof release === "function") release();
}

/** Whether [error] is a refusal of the credits that answers 402 (not enough, or a monthly cap: 3.1.5). */
export function isCreditRefusal(error: unknown): error is CreditError {
    return error instanceof CreditError && (error.code === "insufficient_credits" || error.code === "cap_reached");
}

/** The 402 of an action the owner cannot pay ([refused]): data { reason: "insufficient_credits", action, credits (what it costs), available (what the owner has) }. */
export async function answerInsufficientCredits(httpExec: HttpAction, code: string, refused: CreditError): Promise<any> {
    const price = await priceOfAction(code).catch(() => null);
    if (refused.cap !== null) {
        return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.PAYMENT_REQUIRED, refused.message,
            { ...creditCapData(refused.cap), action: code, credits: price?.credits ?? null });
    }
    return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.PAYMENT_REQUIRED, httpExec.messageOf(ConstMessagesJson.CREDITS_INSUFFICIENT),
        insufficientCreditsData({ action: code, credits: price?.credits ?? null, available: refused.available }));
}

/** The middleware (see the top). */
export function spendCredits(code: string): ExpressHandler {
    return async (req: Request, res: Response, next: NextFunction) => {
        const httpExec: HttpAction = res.locals.httpExec ?? new HttpAction(res);
        const userId = res.locals.jwtData?.id;
        if (userId === undefined || userId === null) return httpExec.unauthorizedError(ConstMessagesJson.INVALID_TOKEN);
        try {
            await startCreditSpend(res, String(userId), code);
            return next();
        } catch (error) {
            if (isCreditRefusal(error)) return answerInsufficientCredits(httpExec, code, error);
            return httpExec.generalError(error, "spendCredits", "SpendCredits");
        }
    };
}
