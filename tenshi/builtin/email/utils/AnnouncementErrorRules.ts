import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { AnnouncementRuleError } from "@TenshiJS/builtin/email/services/AnnouncementService";

/*
    The statuses of the errors of the announcements (AnnouncementService). The client reads data.reason:

      invalid_texts      400 (no text, a language that is not on, a subject or a body empty or too long)
      invalid_audience   400 (an unknown kind, nothing chosen, plans without billing, companies without companies)
      no_recipients      409 (nobody would get it: everybody unsubscribed, or the audience is empty)
*/
export const ANNOUNCEMENT_RULES: RuleTable = {
    errorClass: AnnouncementRuleError,
    codes: {
        invalid_texts: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.INVALID_BODY_REQUEST, reason: "invalid_texts" },
        invalid_audience: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.INVALID_BODY_REQUEST, reason: "invalid_audience" },
        no_recipients: { status: ConstStatusJson.CONFLICT, key: ConstMessagesJson.THERE_ARE_NOT_INFO, reason: "no_recipients" },
    },
    otherwise: { status: ConstStatusJson.NOT_FOUND, key: ConstMessagesJson.THERE_ARE_NOT_INFO },
};
