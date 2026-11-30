import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { OAuthError } from "@TenshiJS/oauth/OAuthErrors";
import { OAuthAccountError } from "@TenshiJS/builtin/auth/services/OAuthLoginService";

/*
    The statuses of the errors of the social login routes (OAuthController). The client gets a text of
    messages.json; the details stay in the server log.

    A provider that cannot be used (start, link):
      not_configured                 503
      disabled                       404 (the provider is off)
      anything else                  404 (unknown provider)

    The account of the request (exchange, unlink):
      required_fields                400
      invalid_code, account_not_found 401
      not_linked                     404
      last_login_method              409
*/
export const OAUTH_PROVIDER_RULES: RuleTable = {
    errorClass: OAuthError,
    codes: {
        not_configured: { status: ConstStatusJson.SERVICE_UNAVAILABLE, key: ConstMessagesJson.OAUTH_PROVIDER_NOT_CONFIGURED },
        disabled: { status: ConstStatusJson.NOT_FOUND, key: ConstMessagesJson.OAUTH_PROVIDER_DISABLED },
    },
    otherwise: { status: ConstStatusJson.NOT_FOUND, key: ConstMessagesJson.OAUTH_PROVIDER_UNKNOWN },
};

export const OAUTH_ACCOUNT_RULES: RuleTable = {
    errorClass: OAuthAccountError,
    codes: {
        required_fields: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.REQUIRED_FIELDS },
        invalid_code: { status: ConstStatusJson.UNAUTHORIZED, key: ConstMessagesJson.OAUTH_INVALID_CODE },
        account_not_found: { status: ConstStatusJson.UNAUTHORIZED, key: ConstMessagesJson.INVALID_TOKEN },
        not_linked: { status: ConstStatusJson.NOT_FOUND, key: ConstMessagesJson.OAUTH_NOT_LINKED },
        last_login_method: { status: ConstStatusJson.CONFLICT, key: ConstMessagesJson.OAUTH_LAST_LOGIN_METHOD },
    },
    otherwise: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.REQUIRED_FIELDS },
};
