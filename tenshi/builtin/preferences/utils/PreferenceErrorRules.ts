import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { PreferenceError } from "@TenshiJS/preferences/PreferenceService";

/*
    The statuses of the errors of the preferences: always 400. An unknown key gets a fixed text; the
    other errors keep their message, which names the key and what it accepts.
*/
export const PREFERENCE_RULES: RuleTable = {
    errorClass: PreferenceError,
    codes: { unknown: { status: ConstStatusJson.VALIDATIONS, key: "PREFERENCE_UNKNOWN" } },
    otherwise: ConstStatusJson.VALIDATIONS,
};