import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { UploadError } from "@TenshiJS/uploads/UploadService";
import { ImportError } from "@TenshiJS/imports/ImportService";
import { ExtractionRequestError } from "@TenshiJS/extraction/ExtractionService";

/*
    The statuses of the errors of the upload routes (and of the imports and extractions made from an
    upload): a missing row is 404, a state that does not allow it is 409, anything the client sent
    wrong is 400. Their messages are written for the client.
*/
const NOT_FOUND_OR_INVALID: RuleTable["codes"] = { NOT_FOUND: ConstStatusJson.NOT_FOUND };

export const UPLOAD_RULES: RuleTable[] = [
    {
        errorClass: UploadError,
        codes: {
            NOT_FOUND: ConstStatusJson.NOT_FOUND,
            INVALID_STATE: ConstStatusJson.CONFLICT,
            PAUSED: ConstStatusJson.CONFLICT,
            EXPIRED: ConstStatusJson.CONFLICT,
        },
        otherwise: ConstStatusJson.VALIDATIONS,
    },
    { errorClass: ImportError, codes: NOT_FOUND_OR_INVALID, otherwise: ConstStatusJson.VALIDATIONS },
    { errorClass: ExtractionRequestError, codes: NOT_FOUND_OR_INVALID, otherwise: ConstStatusJson.VALIDATIONS },
];