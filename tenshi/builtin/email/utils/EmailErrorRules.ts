import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { EmailRuleError } from "@TenshiJS/builtin/email/services/UserEmailService";

/*
    The statuses of the errors of the email routes (UserEmailService). The client gets a text of
    messages.json.

      user_not_found                 404 (no user has that email)
      anything else (no_recipients)  404 (no user matches the filters)
*/
export const EMAIL_RULES: RuleTable = {
    errorClass: EmailRuleError,
    codes: {
        user_not_found: { status: ConstStatusJson.NOT_FOUND, key: ConstMessagesJson.EMAIL_NOT_EXISTS_ERROR },
    },
    otherwise: { status: ConstStatusJson.NOT_FOUND, key: ConstMessagesJson.THERE_ARE_NOT_INFO },
};
