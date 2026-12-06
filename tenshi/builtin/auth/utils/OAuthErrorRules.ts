import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { OAuthError } from "@TenshiJS/oauth/OAuthErrors";
import { OAuthAccountError } from "@TenshiJS/builtin/auth/services/OAuthLoginService";

/*
    The statuses of the errors of the social login routes (OAuthController). The client gets a text of
    messages.json and, in data.reason, the stable code to switch on (the text can change or be
    translated, the code does not); the details stay in the server log.

    A provider that cannot be used, or a refusal of the flow (start, link, confirm):
      not_configured                 503
      disabled                       404 (the provider is off)
      invalid_client_state           400
      identity_in_use                409 (that provider account belongs to another user)
      provider_already_linked        409 (the account already has an account of that provider)
      account_disabled               403
      anything else                  404 (unknown provider)

    The account of the request (exchange, confirm, unlink):
      required_fields                400
      invalid_code, account_not_found 401
      link_session_mismatch          403 (the link was started by another session)
      not_linked                     404
      last_login_method              409

    The errors of the callback (GET /auth/oauth/:provider/callback) are not answered: the browser goes to
    OAUTH.FRONTEND_REDIRECT_URL?error=<code> with the code of OAuthErrorCode (invalid_state, access_denied,
    provider_error, invalid_id_token, email_missing, email_not_verified, account_disabled, identity_in_use,
    provider_already_linked, signup_disabled, role_not_allowed...).
*/
export const OAUTH_PROVIDER_RULES: RuleTable = {
    errorClass: OAuthError,
    codes: {
        not_configured: { status: ConstStatusJson.SERVICE_UNAVAILABLE, key: ConstMessagesJson.OAUTH_PROVIDER_NOT_CONFIGURED, reason: "not_configured" },
        disabled: { status: ConstStatusJson.NOT_FOUND, key: ConstMessagesJson.OAUTH_PROVIDER_DISABLED, reason: "disabled" },
        invalid_client_state: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.OAUTH_INVALID_CLIENT_STATE, reason: "invalid_client_state" },
        identity_in_use: { status: ConstStatusJson.CONFLICT, key: ConstMessagesJson.OAUTH_IDENTITY_IN_USE, reason: "identity_in_use" },
        provider_already_linked: { status: ConstStatusJson.CONFLICT, key: ConstMessagesJson.OAUTH_PROVIDER_ALREADY_LINKED, reason: "provider_already_linked" },
        account_disabled: { status: ConstStatusJson.FORBIDDEN, key: ConstMessagesJson.OAUTH_ACCOUNT_DISABLED, reason: "account_disabled" },
    },
    otherwise: { status: ConstStatusJson.NOT_FOUND, key: ConstMessagesJson.OAUTH_PROVIDER_UNKNOWN, reason: "unknown_provider" },
};

export const OAUTH_ACCOUNT_RULES: RuleTable = {
    errorClass: OAuthAccountError,
    codes: {
        required_fields: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.REQUIRED_FIELDS },
        invalid_code: { status: ConstStatusJson.UNAUTHORIZED, key: ConstMessagesJson.OAUTH_INVALID_CODE, reason: "invalid_code" },
        account_not_found: { status: ConstStatusJson.UNAUTHORIZED, key: ConstMessagesJson.INVALID_TOKEN, reason: "account_not_found" },
        link_session_mismatch: { status: ConstStatusJson.FORBIDDEN, key: ConstMessagesJson.OAUTH_LINK_SESSION_MISMATCH, reason: "link_session_mismatch" },
        not_linked: { status: ConstStatusJson.NOT_FOUND, key: ConstMessagesJson.OAUTH_NOT_LINKED, reason: "not_linked" },
        last_login_method: { status: ConstStatusJson.CONFLICT, key: ConstMessagesJson.OAUTH_LAST_LOGIN_METHOD, reason: "last_login_method" },
    },
    otherwise: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.REQUIRED_FIELDS },
};
