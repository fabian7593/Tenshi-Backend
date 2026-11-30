import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { TenantRequiredError } from "@TenshiJS/tenancy/TenantContext";
import { ROLE_RULES } from "@TenshiJS/builtin/role/utils/RoleErrorRules";
import { OrganizationRuleError } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

/*
    The statuses of the errors of the routes of the organizations, the same for every one of them:

      OrganizationRuleError   invalid 400, not_found 404, not_member / invitation_email 403,
                              the rest 409 (the state of the data does not allow it)
      RoleRuleError           the levels and the last owner (see RoleErrorRules.ts)
      TenantRequiredError     403: no organization chosen
*/
export const ORGANIZATION_RULES: RuleTable[] = [
    {
        errorClass: OrganizationRuleError,
        codes: {
            invalid: ConstStatusJson.VALIDATIONS,
            not_found: ConstStatusJson.NOT_FOUND,
            not_member: ConstStatusJson.FORBIDDEN,
            invitation_email: ConstStatusJson.FORBIDDEN,
        },
        otherwise: ConstStatusJson.CONFLICT,
    },
    { errorClass: TenantRequiredError, codes: {}, otherwise: { status: ConstStatusJson.FORBIDDEN, key: ConstMessagesJson.TENANT_REQUIRED } },
    ROLE_RULES,
];