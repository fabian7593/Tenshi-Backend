/*
    Validation lists of the notification routes: the regex checks and the required body fields.
*/

import { ConstRegex } from "@TenshiJS/consts/Const";
import { Request  } from "@TenshiJS/modules/index";

export const regexValidationList = (req: Request): [string, string][] => {
    return [
        [ConstRegex.LANGUAGE_MAX_LENGHT_REGEX, req.body.language as string]
    ];
};

export const requiredBodyList = (req: Request): string[] => {
    return [
        req.body.code, 
        req.body.subject, 
        req.body.email_message
    ];
}
