import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { DocumentRuleError } from "@TenshiJS/builtin/document/services/DocumentService";

/*
    The statuses of the errors of the document routes (DocumentService). The client gets a text of
    messages.json.

      file_required                              400
      signed_url_expired, signed_url_invalid     403
      anything else (not_found)                  404
*/
export const DOCUMENT_RULES: RuleTable = {
    errorClass: DocumentRuleError,
    codes: {
        file_required: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.REQUIRED_FILE },
        signed_url_expired: { status: ConstStatusJson.FORBIDDEN, key: ConstMessagesJson.SIGNED_URL_EXPIRED },
        signed_url_invalid: { status: ConstStatusJson.FORBIDDEN, key: ConstMessagesJson.SIGNED_URL_INVALID },
    },
    otherwise: { status: ConstStatusJson.NOT_FOUND, key: ConstMessagesJson.DONT_EXISTS },
};
