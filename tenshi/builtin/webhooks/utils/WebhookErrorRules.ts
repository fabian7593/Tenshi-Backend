import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { WebhookError } from "@TenshiJS/webhooks/WebhookService";

/*
    The statuses of the errors of the webhook routes:

      not_found                                        404
      limit_reached                                    409
      not_configured                                   503  (what is missing goes only to the server log)
      invalid_url, invalid_events, invalid_request     400  (the reason is safe to show and says what to fix)
*/
export const WEBHOOK_RULES: RuleTable = {
    errorClass: WebhookError,
    codes: {
        not_found: { status: ConstStatusJson.NOT_FOUND, key: "WEBHOOK_NOT_FOUND" },
        limit_reached: { status: ConstStatusJson.CONFLICT, key: "WEBHOOK_LIMIT_REACHED" },
        not_configured: { status: ConstStatusJson.SERVICE_UNAVAILABLE, key: "WEBHOOK_NOT_CONFIGURED", log: true },
    },
    otherwise: ConstStatusJson.VALIDATIONS,
};