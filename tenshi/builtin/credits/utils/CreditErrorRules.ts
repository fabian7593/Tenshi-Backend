import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable, dataOf, textOf } from "@TenshiJS/errors/answerRuleError";
import { insufficientCreditsData } from "@TenshiJS/errors/RefusalReasons";
import { CreditError } from "@TenshiJS/credits/CreditErrors";
import { PAYMENT_RULES } from "@TenshiJS/builtin/payments/utils/PaymentErrorRules";

/*
    The statuses of the errors of the routes of the credits:

        insufficient_credits       402, data { reason: "insufficient_credits" }
        not_found                  404
        invalid                    400
        in_use, below_zero         409
        idempotency_key_reused     422
        an error of the payments   as every payment route (PaymentErrorRules.ts: 400 without
                                   Idempotency-Key, 422 with another request, 502 the provider...)
*/
export const CREDIT_RULES: RuleTable[] = [
    {
        errorClass: CreditError,
        codes: {
            // Data { reason: "insufficient_credits" }: the screen offers to buy credits, whatever the text says
            insufficient_credits: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.PAYMENT_REQUIRED, textOf(error, httpExec), dataOf(error, insufficientCreditsData())),
            not_found: ConstStatusJson.NOT_FOUND,
            invalid: ConstStatusJson.VALIDATIONS,
            in_use: ConstStatusJson.CONFLICT,
            below_zero: ConstStatusJson.CONFLICT,
            idempotency_key_reused: { status: ConstStatusJson.UNPROCESSABLE_ENTITY, key: ConstMessagesJson.IDEMPOTENCY_KEY_REUSED },
        },
        otherwise: ConstStatusJson.VALIDATIONS,
    },
    ...PAYMENT_RULES,
];