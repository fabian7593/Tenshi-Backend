import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable, dataOf, textOf } from "@TenshiJS/errors/answerRuleError";
import { BillingRuleError } from "@TenshiJS/builtin/billing/validations/PlanValidations";

/*
    The statuses of the rules of the admin routes of the plans, prices and coupons (BillingRuleError):
    not_found 404, invalid 400, the rest 409 (the state of the data does not allow it). ai_at_a_loss is a 400 that says it in
    data.reason, so the screen of the plans tells its own words apart from a body that is wrong.
*/
export const BILLING_ADMIN_RULES: RuleTable = {
    errorClass: BillingRuleError,
    codes: {
        not_found: ConstStatusJson.NOT_FOUND,
        invalid: ConstStatusJson.VALIDATIONS,
        ai_at_a_loss: (error: BillingRuleError, httpExec) =>
            httpExec.dynamicErrorMessageDirectly(ConstStatusJson.VALIDATIONS, textOf(error, httpExec), dataOf(error, { reason: error.code })),
    },
    otherwise: ConstStatusJson.CONFLICT,
};