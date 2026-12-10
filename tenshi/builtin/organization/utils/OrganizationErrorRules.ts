import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleAnswer, RuleTable, dataOf, textOf } from "@TenshiJS/errors/answerRuleError";
import { TenantRequiredError } from "@TenshiJS/tenancy/TenantContext";
import { ROLE_RULES } from "@TenshiJS/builtin/role/utils/RoleErrorRules";
import { SeatsInfo, SeatsLimitError } from "@TenshiJS/builtin/organization/services/OrganizationSeats";
import { ClientLimitError, ClientLimitInfo } from "@TenshiJS/builtin/organization/services/AgencyService";
import { BrandingContrastError, BrandingPlanError, SlugWaitError } from "@TenshiJS/builtin/organization/services/OrganizationBranding";
import type { DomainTakenError } from "@TenshiJS/builtin/organization/services/OrganizationDomain";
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

/** The numbers of a seats refusal, as the answer shows them (per_seat: the way out is to buy more seats, POST /me/subscription/seats). */
const seatsData = (seats: SeatsInfo) => ({ limit: seats.limit, used: seats.used, members: seats.members, invitations: seats.invitations, plan: seats.plan,
                                           upgrade_available: seats.upgrade_available, per_seat: seats.per_seat });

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
            // 2.1l.1, branding: the switch is off (404), the plan lacks the feature (402), the accent fails the contrast (400, per theme)
            branding_off: withReason(ConstStatusJson.NOT_FOUND),
            white_label_off: withReason(ConstStatusJson.NOT_FOUND),
            uploads_off: withReason(ConstStatusJson.NOT_FOUND),
            feature_not_in_plan: (error, httpExec) => {
                const plan = error as BrandingPlanError;
                return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.PAYMENT_REQUIRED, textOf(error, httpExec),
                    { reason: "feature_not_in_plan", feature: plan.feature, plan: plan.plan, upgrade_available: plan.upgradeAvailable });
            },
            low_contrast: (error, httpExec) => {
                const { contrast } = error as BrandingContrastError;
                return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.VALIDATIONS, textOf(error, httpExec),
                    dataOf(error, { reason: "low_contrast", field: "accent_color", details: contrast.themes.map(theme => ({ theme: theme.theme, ok: theme.ok, reason: theme.reason, ratio: theme.ratio, required: theme.required, background: theme.background })), on_accent: contrast.on_accent }));
            },
            // 2.1l.2, the agency shape: the switch is off (404, the routes do not exist); the plan has no free client workspace (402, like the other limits)
            sub_accounts_off: withReason(ConstStatusJson.NOT_FOUND),
            client_workspaces_limit: (error, httpExec) => {
                const info: ClientLimitInfo = (error as ClientLimitError).info;
                return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.PAYMENT_REQUIRED, textOf(error, httpExec),
                    { reason: "client_workspaces_limit", metric: "client_workspaces", ...info });
            },
            // 2.1q, the custom domain: the switch is off (404); another company has it (409, with the record that proves it is yours when nobody did)
            custom_domains_off: withReason(ConstStatusJson.NOT_FOUND),
            domain_taken: (error, httpExec) => {
                const { records } = error as DomainTakenError;
                return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.CONFLICT, textOf(error, httpExec), dataOf(error, { reason: "domain_taken", records: records ?? [] }));
            },
            slug_retired: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.CONFLICT, textOf(error, httpExec),
                dataOf(error, { reason: "slug_retired", available_at: (error as SlugWaitError).availableAt.toISOString() })),
        },
        otherwise: withReason(ConstStatusJson.CONFLICT),
    },
    { errorClass: TenantRequiredError, codes: {}, otherwise: { status: ConstStatusJson.FORBIDDEN, key: ConstMessagesJson.TENANT_REQUIRED } },
    ROLE_RULES,
];
