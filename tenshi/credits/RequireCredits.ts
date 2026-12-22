import { Request, Response, NextFunction, RequestHandler as ExpressHandler } from "express";
import HttpAction from "tenshi/helpers/HttpAction";
import { ConstMessagesJson, ConstStatusJson } from "tenshi/consts/Const";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { creditService } from "tenshi/credits/CreditService";
import { agencyNameOf, creditPayerOf, noCreditsOfAgency } from "tenshi/credits/CreditPayer";
import { insufficientCreditsData } from "tenshi/errors/RefusalReasons";

/*
    requireCredits(n): an Express middleware for a route that needs n available AI credits (phase
    B2). It goes after StartMiddleware (which reads the JWT):

        this.router.post("/reports/summary", requireCredits(50), handler);

      - no JWT                                  -> 401
      - the owner has less than n available     -> 402 CREDITS_INSUFFICIENT, data { reason: "insufficient_credits" }
        (a client workspace whose agency pays: it says to ask the agency, data.paid_by_agency)
      - the module credits is off                -> next() (nothing is required)

    It only checks: the AI calls of the route hold and charge their own credits (AIClient). Routes
    built with RequestHandlerBuilder can use .requireCredits(n) instead (checked with the permission).
*/

/** Whether who pays what [userId] does now (the user, the active organization, or its agency) has [credits] available. */
export async function hasCredits(userId: string, credits: number): Promise<boolean> {
    if (!isModuleActive("credits")) return true;
    const payer = await creditPayerOf(userId);
    if (payer === null) return false;
    return (await creditService().balanceOf(payer.owner)).available >= credits;
}

/** The 402 of [userId] without enough credits: to buy a pack, or to ask the agency that pays them. */
export async function answerNoCredits(httpExec: HttpAction, userId: string): Promise<any> {
    const payer = await creditPayerOf(userId);
    if (payer === null || payer.usedBy === null) {
        return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.PAYMENT_REQUIRED, httpExec.messageOf(ConstMessagesJson.CREDITS_INSUFFICIENT), insufficientCreditsData());
    }
    const agency = await agencyNameOf(payer.owner.id);
    return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.PAYMENT_REQUIRED, noCreditsOfAgency(agency).message, insufficientCreditsData({ paid_by_agency: agency }));
}

export function requireCredits(credits: number): ExpressHandler {
    return async (req: Request, res: Response, next: NextFunction) => {
        const httpExec: HttpAction = res.locals.httpExec ?? new HttpAction(res);
        const userId = res.locals.jwtData?.id;
        if (userId === undefined || userId === null) {
            return httpExec.unauthorizedError(ConstMessagesJson.INVALID_TOKEN);
        }
        try {
            if (await hasCredits(String(userId), credits)) return next();
            return await answerNoCredits(httpExec, String(userId));
        } catch (error) {
            next(error);
        }
    };
}
