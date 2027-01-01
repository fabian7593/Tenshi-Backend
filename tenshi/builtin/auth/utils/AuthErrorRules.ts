import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable, dataOf } from "@TenshiJS/errors/answerRuleError";
import { AuthRuleError } from "@TenshiJS/builtin/auth/services/AuthService";
import { SessionLimitError } from "@TenshiJS/builtin/auth/services/SessionLimit";
import { answerPasswordPolicy } from "@TenshiJS/security/PasswordPolicy";
import { getMessage } from "@TenshiJS/utils/jsonUtils";

/*
    The statuses of the errors of the account routes (AuthService). The client gets a text of
    messages.json; the password policy answers the text of the failed rules and their codes
    (data { field, rules }), which says what the password needs. Nothing here tells whether an account exists.

      required_fields, consent_type_unknown   400
      invalid_news_emails                     400, the field news_emails
      consents_required                       400, data { reason: "consents_required", missing: [{ type, version }] } (PRIVACY.REQUIRED_CONSENTS)
      role_not_public                         403
      invalid_credentials                     401 (the same answer for a wrong password and an unknown account)
      account_locked                          401, data { reason: "account_locked" } (Retry-After); only with the right password
      account_not_confirmed                   403, data { reason: "account_not_confirmed" }; only with the right password
      account_suspended                       403, data { reason: "account_suspended" }; only with the right password
      registration_disabled                   403, data { reason: "registration_disabled" } (AUTH.REGISTRATION_ENABLED = false)
      support_visit_ended                     401, data { reason: "support_visit_ended" } (the refresh token of a support visit that ended)
      organization_suspended                  401, data { reason: "organization_suspended" } (the refresh token of a session the platform ended by suspending its company)
      organization_closed                     401, data { reason: "organization_closed" } (the refresh token of a session that ended when its company closed)
      workspace_paused                        401, data { reason: "workspace_paused" } (the refresh token of a session that ended when its client workspace was paused)
      rate_limited                            429, data { reason: "rate_limited" } (Retry-After)
      password_policy                         the status of the regex (REGEX)
      anything else (a token or a link)       401 INVALID_TOKEN
*/
export const AUTH_RULES: RuleTable = {
    errorClass: AuthRuleError,
    codes: {
        required_fields: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.REQUIRED_FIELDS },
        consent_type_unknown: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.CONSENT_TYPE_UNKNOWN },
        invalid_news_emails: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.VALIDATIONS, error.message, dataOf(error, { field: "news_emails" })),
        consents_required: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(
            ConstStatusJson.VALIDATIONS, getMessage(ConstMessagesJson.CONSENTS_REQUIRED), { reason: "consents_required", missing: (error as AuthRuleError).missingConsents ?? [] }),
        role_not_public: { status: ConstStatusJson.FORBIDDEN, key: ConstMessagesJson.ROLE_AUTH_ERROR },
        invalid_credentials: { status: ConstStatusJson.UNAUTHORIZED, key: ConstMessagesJson.INVALID_CREDENTIALS },
        account_locked: { status: ConstStatusJson.UNAUTHORIZED, key: ConstMessagesJson.ACCOUNT_LOCKED, reason: "account_locked" },
        account_not_confirmed: { status: ConstStatusJson.FORBIDDEN, key: ConstMessagesJson.ACCOUNT_NOT_CONFIRMED, reason: "account_not_confirmed" },
        account_suspended: { status: ConstStatusJson.FORBIDDEN, key: ConstMessagesJson.ACCOUNT_SUSPENDED, reason: "account_suspended" },
        registration_disabled: { status: ConstStatusJson.FORBIDDEN, key: ConstMessagesJson.REGISTRATION_DISABLED, reason: "registration_disabled" },
        support_visit_ended: { status: ConstStatusJson.UNAUTHORIZED, key: ConstMessagesJson.SUPPORT_VISIT_ENDED, reason: "support_visit_ended" },
        organization_suspended: { status: ConstStatusJson.UNAUTHORIZED, key: ConstMessagesJson.SESSION_ORGANIZATION_SUSPENDED, reason: "organization_suspended" },
        organization_closed: { status: ConstStatusJson.UNAUTHORIZED, key: ConstMessagesJson.SESSION_ORGANIZATION_CLOSED, reason: "organization_closed" },
        workspace_paused: { status: ConstStatusJson.UNAUTHORIZED, key: ConstMessagesJson.SESSION_WORKSPACE_PAUSED, reason: "workspace_paused" },
        rate_limited: { status: ConstStatusJson.TOO_MANY_REQUESTS, key: ConstMessagesJson.TOO_MANY_REQUESTS, reason: "rate_limited" },
        password_policy: (error, httpExec) => answerPasswordPolicy(httpExec, (error as AuthRuleError).passwordRules ?? []),
    },
    otherwise: { status: ConstStatusJson.UNAUTHORIZED, key: ConstMessagesJson.INVALID_TOKEN },
};

/**
 * The refusal of a login that would pass AUTH.SESSIONS.MAX_PER_USER (ON_LIMIT "refuse_new"): 409 with data { reason: "too_many_sessions" }.
 * Every route that can finish a login (password, social login, second step of 2FA) answers it, so it is a table of its own.
 */
export const SESSION_LIMIT_RULES: RuleTable = {
    errorClass: SessionLimitError,
    codes: {},
    otherwise: { status: ConstStatusJson.CONFLICT, key: ConstMessagesJson.TOO_MANY_SESSIONS, reason: "too_many_sessions" },
};