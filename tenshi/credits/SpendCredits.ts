import { Request, Response, NextFunction, RequestHandler as ExpressHandler } from "express";
import HttpAction from "tenshi/helpers/HttpAction";
import { ConstMessagesJson, ConstStatusJson } from "tenshi/consts/Const";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { outsideTransaction } from "tenshi/persistance/TransactionScope";
import { insertLogBackend } from "tenshi/utils/logsUtils";
import { creditCapData, insufficientCreditsData } from "tenshi/errors/RefusalReasons";
import { creditService } from "tenshi/credits/CreditService";
import { creditPayerOf } from "tenshi/credits/CreditPayer";
import { CreditError } from "tenshi/credits/CreditErrors";
import { priceOfAction } from "tenshi/credits/CreditActions";

/*
    Phase 2.1p.2: spendCredits(code) charges the price of an action declared with declareCreditAction (tenshi/credits/CreditActions.ts)
    from the credits of the owner (the user, or the active organization in multi-tenant mode). It goes after StartMiddleware (the JWT):

        this.router.post("/products/describe", spendCredits("product_description"), handler);

    or, in a route built with RequestHandlerBuilder, .spendCredits("product_description") (checked after the permission, like requireCredits).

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

    An action that calls the AI. Every call of AIClient charges its own tokens (DatabaseCreditMeter), so with a fixed price on top the
    customer would pay twice. The call says whether the price already covers it:

        await getAIClient().chat(request, { purpose: "product_description", userId, free: coveredByAction(res) });
        await spendCreditsFor(userId, "product_description", credits => getAIClient().chat(request, { purpose, userId, free: credits > 0 }));

      the price was reserved   free is true: the tokens are measured (ai_usage) and not charged; the customer pays the price
      nothing was reserved     (the platform turned the action off, or its price is 0) free is false: the tokens are charged, like in
                               any call of the AI. To give the action away and pay its model yourself, write free: true.

    The same context goes to every step of runTools and of an agent, so all their calls are covered.
*/

/** What happened before the action: "free" (nothing reserved) or "reserved" (charged or released when the route answers). */
export type CreditSpendStart = "free" | "reserved";

interface ActionHold {
    credits: number;
    reservationId: number;
    /** Charges it or gives it back, once. Never throws: a failure is logged (the job frees a hold that is never closed) */
    end(charge: boolean): Promise<void>;
}

/** The price of the action [code] held for the owner of [userId], or null when it costs nothing. */
async function holdAction(userId: string, code: string): Promise<ActionHold | null> {
    if (!isModuleActive("credits")) return null;
    const price = await priceOfAction(code);
    if (price === null) throw new Error(`spendCredits("${code.slice(0, 100)}"): the action was never declared (declareCreditAction)`);
    if (!price.active || price.credits <= 0) return null;
    const payer = await creditPayerOf(userId);
    if (payer === null) throw new CreditError("insufficient_credits", "There is no wallet to charge this action to").withAvailable(0);
    // Its own transaction: the hold is visible to the other requests at once, and the work of the route can never roll it back
    const reservation = await outsideTransaction(() => creditService().reserve(payer.owner, price.credits, `action:${code}`, null, userId, null, payer.usedBy));
    let done = false;
    return {
        credits: price.credits, reservationId: reservation.id,
        async end(charge) {
            if (done) return;
            done = true;
            const work = async (): Promise<unknown> => charge
                ? creditService().settle(reservation.id, price.credits, price.name, `action:${code}`)
                : creditService().release(reservation.id, "released");
            await outsideTransaction(work).catch((error: unknown) => insertLogBackend("spendCredits", "SpendCredits",
                `The reservation ${reservation.id} of the action ${code} could not be ${charge ? "charged" : "released"}: ${error instanceof Error ? error.message : String(error)}`,
                500, "ERROR", userId, null).catch(() => undefined));
        },
    };
}

/**
 * 3.1.26: the same for work without a request, such as a job: [work] gets what the action costs (0: free), which is charged when it
 * ends well and [used] its answer (by default, always), and given back when it fails.
 */
export async function spendCreditsFor<T>(userId: string, code: string, work: (credits: number) => Promise<T>, used: (answer: T) => boolean = () => true): Promise<T> {
    const hold = await holdAction(userId, code);
    let charge = false;
    try {
        const answer = await work(hold?.credits ?? 0);
        charge = used(answer);
        return answer;
    } finally {
        await hold?.end(charge);
    }
}

/**
 * Reserves the price of [code] for the owner of [userId] and charges it, or releases it, when the route answers [res] (see the top).
 * Throws CreditError "insufficient_credits" when the owner has not enough, and an Error when [code] was never declared.
 */
export async function startCreditSpend(res: Response, userId: string, code: string): Promise<CreditSpendStart> {
    const hold = await holdAction(userId, code);
    if (hold === null) return "free";
    // The answer does not wait for it
    const end = (charge: boolean) => void hold.end(charge);
    // Node calls "finish" only when the person is still there: the answer of the route is what says how the work went
    const send = res.end as (...parts: unknown[]) => Response;
    res.end = ((...parts: unknown[]) => {
        end(res.statusCode < 400);
        return send.apply(res, parts);
    }) as Response["end"];
    res.locals.creditSpend = { action: code, credits: hold.credits, reservationId: hold.reservationId, release: () => end(false) };
    return "reserved";
}

/**
 * 3.1.21: releases now the reservation of startCreditSpend on [res] (nothing is charged, whatever the route answers): for work the
 * route did not do after all, such as a search of the web for a question the rules of the AI stopped. Nothing without one.
 */
export function releaseCreditSpend(res: Response): void {
    const release = res.locals.creditSpend?.release;
    if (typeof release === "function") release();
    // What comes after is no longer paid by the action (coveredByAction)
    res.locals.creditSpend = undefined;
}

/**
 * Whether the action of this route has its price reserved now, so its calls to the AI are not charged again: the [free] of their
 * context (see the top). False when the action is turned off or costs 0, while the module credits is off, and after releaseCreditSpend.
 */
export function coveredByAction(res: Response): boolean {
    return res.locals.creditSpend !== undefined;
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
    // The client of an agency asks its agency: the message says who, and nothing says what the agency has
    if (refused.agency !== null) {
        return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.PAYMENT_REQUIRED, refused.message,
            insufficientCreditsData({ action: code, credits: price?.credits ?? null, paid_by_agency: refused.agency }));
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
