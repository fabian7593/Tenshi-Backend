import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { TwoFactorError } from "@TenshiJS/builtin/auth/services/TwoFactorService";

/*
    The statuses of the errors of the two-factor routes. The client gets a text of messages.json, never
    the message of the error; which key is missing (not_configured) goes only to the server log.

      not_configured                             503
      already_enabled, not_started, not_enabled  409
      required_by_role                           403
      anything else (a wrong code)               400
*/
export const TWO_FACTOR_RULES: RuleTable = {
    errorClass: TwoFactorError,
    codes: {
        not_configured: { status: ConstStatusJson.SERVICE_UNAVAILABLE, key: ConstMessagesJson.TWO_FACTOR_NOT_CONFIGURED, log: true },
        already_enabled: { status: ConstStatusJson.CONFLICT, key: ConstMessagesJson.TWO_FACTOR_ALREADY_ENABLED },
        not_started: { status: ConstStatusJson.CONFLICT, key: ConstMessagesJson.TWO_FACTOR_NOT_STARTED },
        not_enabled: { status: ConstStatusJson.CONFLICT, key: ConstMessagesJson.TWO_FACTOR_NOT_ENABLED },
        required_by_role: { status: ConstStatusJson.FORBIDDEN, key: ConstMessagesJson.TWO_FACTOR_REQUIRED_BY_ROLE },
    },
    otherwise: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.TWO_FACTOR_INVALID_CODE },
};