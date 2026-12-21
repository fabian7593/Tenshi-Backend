import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable, dataOf, textOf } from "@TenshiJS/errors/answerRuleError";
import { REASON_CREDITS_PAID_BY_AGENCY, creditCapData, insufficientCreditsData } from "@TenshiJS/errors/RefusalReasons";
import { ROLE_RULES } from "@TenshiJS/builtin/role/utils/RoleErrorRules";
import { CreditError } from "@TenshiJS/credits/CreditErrors";
import { PAYMENT_RULES } from "@TenshiJS/builtin/payments/utils/PaymentErrorRules";

/*
    The statuses of the errors of the routes of the credits:

        insufficient_credits       402, data { reason: "insufficient_credits" } (paid_by_agency: the name of the agency a client has to ask)
        paid_by_agency             409, data { reason: "credits_paid_by_agency", agency }: nothing is bought or chosen in the workspace of a client
        not_found                  404
        invalid                    400
        in_use, below_zero         409
        idempotency_key_reused     422
        auto_pay_unavailable       409 (3.1.3)
        no_payment_method          409 (3.1.3)
        payment_failed             402, data { reason: "insufficient_credits", paused: "payment_failed" } (3.1.3)
        cap_reached                402, data { reason: "credit_cap", cap, source, limit, used, resets_at } (3.1.5)
        caps_unavailable           409 (3.1.5)
        a rule of the roles        as the routes of the roles (3.1.5: a cap of a role or a person above the level of the actor is 403)
        an error of the payments   as every payment route (PaymentErrorRules.ts: 400 without
                                   Idempotency-Key, 422 with another request, 502 the provider...)
*/
export const CREDIT_RULES: RuleTable[] = [
    {
        errorClass: CreditError,
        codes: {
            // Data { reason: "insufficient_credits" }: the screen offers to buy credits, whatever the text says
            insufficient_credits: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.PAYMENT_REQUIRED, textOf(error, httpExec),
                dataOf(error, insufficientCreditsData(error.agency === null ? null : { paid_by_agency: error.agency }))),
            paid_by_agency: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.CONFLICT, textOf(error, httpExec),
                dataOf(error, { reason: REASON_CREDITS_PAID_BY_AGENCY, agency: error.agency })),
            not_found: ConstStatusJson.NOT_FOUND,
            invalid: ConstStatusJson.VALIDATIONS,
            in_use: ConstStatusJson.CONFLICT,
            below_zero: ConstStatusJson.CONFLICT,
            idempotency_key_reused: { status: ConstStatusJson.UNPROCESSABLE_ENTITY, key: ConstMessagesJson.IDEMPOTENCY_KEY_REUSED },
            auto_pay_unavailable: ConstStatusJson.CONFLICT,
            no_payment_method: ConstStatusJson.CONFLICT,
            // The AI is paused until the overage is paid: the screen offers to retry the charge
            payment_failed: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.PAYMENT_REQUIRED, textOf(error, httpExec),
                dataOf(error, insufficientCreditsData({ paused: "payment_failed" }))),
            // A monthly cap: the screen says which one (the company, or the person) and when it starts again
            cap_reached: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.PAYMENT_REQUIRED, textOf(error, httpExec),
                dataOf(error, error.cap !== null ? creditCapData(error.cap) : insufficientCreditsData())),
            caps_unavailable: ConstStatusJson.CONFLICT,
        },
        otherwise: ConstStatusJson.VALIDATIONS,
    },
    ROLE_RULES,
    ...PAYMENT_RULES,
];