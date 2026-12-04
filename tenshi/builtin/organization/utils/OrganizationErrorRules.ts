import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleAnswer, RuleTable, textOf } from "@TenshiJS/errors/answerRuleError";
import { TenantRequiredError } from "@TenshiJS/tenancy/TenantContext";
import { ROLE_RULES } from "@TenshiJS/builtin/role/utils/RoleErrorRules";
import { OrganizationRuleError } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

/*
    The statuses of the errors of the routes of the organizations, the same for every one of them:

      OrganizationRuleError   invalid 400, not_found 404, not_member / invitation_email 403,
                              the rest 409 (the state of the data does not allow it).
                              Every answer carries data { reason }: the code of the rule, stable, so a
                              screen can show its own text (the info is in the language of Accept-Language)
      RoleRuleError           the levels and the last owner (see RoleErrorRules.ts)
      TenantRequiredError     403: no organization chosen
*/

/** The answer of a rule of the organizations: [status], the text of the error and data { reason: code }. */
const withReason = (status: string): RuleAnswer => (error, httpExec) =>
    httpExec.dynamicErrorMessageDirectly(status, textOf(error, httpExec), { reason: (error as OrganizationRuleError).code });

export const ORGANIZATION_RULES: RuleTable[] = [
    {
        errorClass: OrganizationRuleError,
        codes: {
            invalid: withReason(ConstStatusJson.VALIDATIONS),
            not_found: withReason(ConstStatusJson.NOT_FOUND),
            not_member: withReason(ConstStatusJson.FORBIDDEN),
            invitation_email: withReason(ConstStatusJson.FORBIDDEN),
        },
        otherwise: withReason(ConstStatusJson.CONFLICT),
    },
    { errorClass: TenantRequiredError, codes: {}, otherwise: { status: ConstStatusJson.FORBIDDEN, key: ConstMessagesJson.TENANT_REQUIRED } },
    ROLE_RULES,
];
