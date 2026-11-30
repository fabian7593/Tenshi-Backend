import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { BillingRuleError } from "@TenshiJS/builtin/billing/validations/PlanValidations";

/*
    The statuses of the rules of the admin routes of the plans, prices and coupons (BillingRuleError):
    not_found 404, invalid 400, the rest 409 (the state of the data does not allow it).
*/
export const BILLING_ADMIN_RULES: RuleTable = {
    errorClass: BillingRuleError,
    codes: { not_found: ConstStatusJson.NOT_FOUND, invalid: ConstStatusJson.VALIDATIONS },
    otherwise: ConstStatusJson.CONFLICT,
};