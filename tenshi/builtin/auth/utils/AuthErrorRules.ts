import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { AuthRuleError } from "@TenshiJS/builtin/auth/services/AuthService";

/*
    The statuses of the errors of the account routes (AuthService). The client gets a text of
    messages.json; the password policy answers the message of the policy (regex.json), which says
    what the password needs. Nothing here tells whether an account exists.

      required_fields, consent_type_unknown   400
      role_not_public                         403
      invalid_credentials, account_locked     401
      password_policy                         the status of the regex (REGEX)
      anything else (a token or a link)       401 INVALID_TOKEN
*/
export const AUTH_RULES: RuleTable = {
    errorClass: AuthRuleError,
    codes: {
        required_fields: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.REQUIRED_FIELDS },
        consent_type_unknown: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.CONSENT_TYPE_UNKNOWN },
        role_not_public: { status: ConstStatusJson.FORBIDDEN, key: ConstMessagesJson.ROLE_AUTH_ERROR },
        invalid_credentials: { status: ConstStatusJson.UNAUTHORIZED, key: ConstMessagesJson.INVALID_CREDENTIALS },
        account_locked: { status: ConstStatusJson.UNAUTHORIZED, key: ConstMessagesJson.ACCOUNT_LOCKED },
        password_policy: ConstStatusJson.REGEX,
    },
    otherwise: { status: ConstStatusJson.UNAUTHORIZED, key: ConstMessagesJson.INVALID_TOKEN },
};
