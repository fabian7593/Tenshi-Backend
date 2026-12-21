/*
    Validation lists of the user routes: the regex checks and the required body fields.
*/

import { ConstRegex } from "@TenshiJS/consts/Const";
import { Request } from "@TenshiJS/modules/index";
export const regexValidationList = (req: Request): [string, string][] => {
    return [
        [ConstRegex.EMAIL_REGEX, req.body.email as string],
        [ConstRegex.PASSWORD_REQUIRED_REGEX, req.body.password as string],
        [ConstRegex.LANGUAGE_MAX_LENGHT_REGEX, req.body.language as string]
    ];
};

// The login checks no complexity: an account created before a change of the password rule must still
// log in, and an error here would tell what the rule is (AuthService.login refuses a bad password with
// the same answer as a wrong one). Only the language is checked.
export const regexValidationLoginList = (req: Request): [string, string][] => {
    return [
        [ConstRegex.LANGUAGE_MAX_LENGHT_REGEX, req.body.language as string]
    ];
};

// Role_code is optional (a registration without it gets the default role of the database, the
// client role at first)
export const requiredBodyList = (req: Request): string[] => {
    return [
        req.body.first_name,
        req.body.last_name,
        req.body.email,
        req.body.password
    ];
}
      
/** The account an administrator creates (POST /user/add): the password is optional, the person chooses one with the link of the email. */
export const requiredBodyAddList = (req: Request): string[] => {
    return [
        req.body.first_name,
        req.body.last_name,
        req.body.email
    ];
}

export const regexValidationRecoverUserAndPassList = (req: Request): [string, string][] => {
    return [
        [ConstRegex.EMAIL_REGEX, req.body.email as string]
    ];
};

export const requiredBodyRecoverUserAndPassList = (req: Request): string[] => {
    return [
        req.body.email
    ];
}
      
