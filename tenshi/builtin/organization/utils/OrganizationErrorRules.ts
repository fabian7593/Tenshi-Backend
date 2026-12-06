import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleAnswer, RuleTable, dataOf, textOf } from "@TenshiJS/errors/answerRuleError";
import { TenantRequiredError } from "@TenshiJS/tenancy/TenantContext";
import { ROLE_RULES } from "@TenshiJS/builtin/role/utils/RoleErrorRules";
import { SeatsInfo, SeatsLimitError } from "@TenshiJS/builtin/organization/services/OrganizationSeats";
import { OrganizationRuleError } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

/*
    The statuses of the errors of the routes of the organizations, the same for every one of them:

      OrganizationRuleError   invalid 400, not_found 404, not_member / invitation_email / organization_suspended 403,
                              the rest 409 (the state of the data does not allow it).
                              Every answer carries data { reason }: the code of the rule, stable, so a
                              screen can show its own text (the info is English, for developers)
      RoleRuleError           the levels and the last owner (see RoleErrorRules.ts)
      TenantRequiredError     403: no organization chosen
*/

/** The numbers of a seats refusal, as the answer shows them. */
const seatsData = (seats: SeatsInfo) => ({ limit: seats.limit, used: seats.used, members: seats.members, invitations: seats.invitations, plan: seats.plan, upgrade_available: seats.upgrade_available });

/** The answer of a rule of the organizations: [status], the text of the error and data { reason: code }. */
const withReason = (status: string): RuleAnswer => (error, httpExec) =>
    httpExec.dynamicErrorMessageDirectly(status, textOf(error, httpExec), dataOf(error, { reason: (error as OrganizationRuleError).code }));

export const ORGANIZATION_RULES: RuleTable[] = [
    {
        errorClass: OrganizationRuleError,
        codes: {
            invalid: withReason(ConstStatusJson.VALIDATIONS),
            not_found: withReason(ConstStatusJson.NOT_FOUND),
            not_member: withReason(ConstStatusJson.FORBIDDEN),
            invitation_email: withReason(ConstStatusJson.FORBIDDEN),
            creation_not_allowed: withReason(ConstStatusJson.FORBIDDEN),
            // A suspended company: 403 when someone tries to enter it, 409 (same reason) when an invitation to it is accepted
            organization_suspended: withReason(ConstStatusJson.FORBIDDEN),
            invitation_organization_suspended: (error, httpExec) =>
                httpExec.dynamicErrorMessageDirectly(ConstStatusJson.CONFLICT, textOf(error, httpExec), dataOf(error, { reason: "organization_suspended" })),
            // The plan limit of members: 402 like the other limits, with the numbers the screen shows
            seats_limit: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.PAYMENT_REQUIRED, textOf(error, httpExec),
                { reason: 'seats_limit', metric: 'members', ...seatsData((error as SeatsLimitError).seats) }),
        },
        otherwise: withReason(ConstStatusJson.CONFLICT),
    },
    { errorClass: TenantRequiredError, codes: {}, otherwise: { status: ConstStatusJson.FORBIDDEN, key: ConstMessagesJson.TENANT_REQUIRED } },
    ROLE_RULES,
];
