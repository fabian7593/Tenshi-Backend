import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable, dataOf } from "@TenshiJS/errors/answerRuleError";
import { answerPasswordPolicy } from "@TenshiJS/security/PasswordPolicy";
import { AccountRuleError } from "@TenshiJS/builtin/user/services/AccountService";

/*
    The statuses of the errors of /me/profile and /me/password (AccountService). A wrong current
    password is a 400, never a 401: the user is logged in, and a front end that logs out on 401
    would close the session of a user that only mistyped. Nothing here tells more than "it is not correct".

      invalid_token                  401
      not_found                      404
      no_fields, required_fields     400
      invalid_field                  400, data { field }
      wrong_password, same_password  400, data { reason: "current_password_wrong" | "same_as_current" }
      password_policy                the status of the regex (REGEX), data { field, rules } as in the register
      invalid_email                  400 (REGEX), data { field: "new_email", reason: "invalid_email" }
      same_email                     400, data { reason: "same_as_current_email" }
      email_in_use                   409, data { reason: "email_in_use" }
      email_undeliverable            409, data { reason: "email_undeliverable" } (news_emails true on an address that bounced or complained)
      link_invalid                   401, data { reason: "link_invalid" } (the link of the email: wrong, used or expired)
      account_locked                 429, data { reason: "account_locked" } (Retry-After when it opens by itself)
*/
export const ACCOUNT_RULES: RuleTable = {
    errorClass: AccountRuleError,
    codes: {
        invalid_token: { status: ConstStatusJson.UNAUTHORIZED, key: ConstMessagesJson.INVALID_TOKEN },
        no_fields: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.PROFILE_NO_FIELDS },
        required_fields: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.REQUIRED_FIELDS },
        invalid_field: (error, httpExec) =>
            httpExec.dynamicErrorMessageDirectly(ConstStatusJson.REGEX, error.message, dataOf(error, { field: (error as AccountRuleError).field })),
        wrong_password: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.CURRENT_PASSWORD_WRONG, reason: "current_password_wrong" },
        same_password: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.PASSWORD_SAME_AS_CURRENT, reason: "same_as_current" },
        password_policy: (error, httpExec) => answerPasswordPolicy(httpExec, (error as AccountRuleError).passwordRules ?? []),
        invalid_email: (error, httpExec) =>
            httpExec.dynamicErrorMessageDirectly(ConstStatusJson.REGEX, error.message, { field: (error as AccountRuleError).field, reason: "invalid_email" }),
        same_email: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.EMAIL_CHANGE_SAME, reason: "same_as_current_email" },
        email_in_use: { status: ConstStatusJson.CONFLICT, key: ConstMessagesJson.EMAIL_IN_USE, reason: "email_in_use" },
        email_undeliverable: { status: ConstStatusJson.CONFLICT, key: ConstMessagesJson.EMAIL_UNDELIVERABLE, reason: "email_undeliverable" },
        link_invalid: { status: ConstStatusJson.UNAUTHORIZED, key: ConstMessagesJson.EMAIL_CHANGE_LINK_INVALID, reason: "link_invalid" },
        account_locked: { status: ConstStatusJson.TOO_MANY_REQUESTS, key: ConstMessagesJson.ACCOUNT_LOCKED, reason: "account_locked" },
    },
    otherwise: { status: ConstStatusJson.NOT_FOUND, key: ConstMessagesJson.DONT_EXISTS },
};
