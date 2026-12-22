import { Request } from 'express';
import JWTObject  from 'tenshi/objects/JWTObject';
import HttpAction from 'tenshi/helpers/HttpAction';
import { isAccessTokenRevoked, normalizeToken } from "tenshi/utils/nodeCacheUtils";
import { closedSessionNotice, touchSessionActivity } from "tenshi/security/SessionActivity";
import { apiKeyMatch } from "tenshi/utils/apiKeyUtils";

import ConfigManager  from "tenshi/config/ConfigManager";
import { getMessage, getRegex } from "tenshi/utils/jsonUtils";
import RegexObject, { toRegExp } from "tenshi/objects/RegexObject";
import {  ConstStatusJson, ConstGeneral, ConstMessagesJson, ConstRegex } from "tenshi/consts/Const";
import { ServerResponse } from 'http';
import JWTService from 'tenshi/helpers/JWT';
import { requestIdentityOf } from 'tenshi/tenancy/TenantClaims';
import { fieldError, fieldErrorsData, requiredFields } from 'tenshi/errors/FieldErrors';

/** The field a regex rule of regex.json checks, from its name: EMAIL_REGEX -> email, LANGUAGE_MAX_LENGHT_REGEX -> language. */
function fieldOfRule(ruleName: string): string {
    const field = ruleName.replace(/_(REGEX|REQUIRED|MAX_LENGHT|MAX_LENGTH)$/g, "").replace(/_(REGEX|REQUIRED|MAX_LENGHT|MAX_LENGTH)$/g, "").toLowerCase();
    return field === "" ? "body" : field;
}
/*
    This Validations Class have all the required validation in the app
*/

export default class Validations{
    private req: Request;
    private httpAction: HttpAction;

    constructor(req: Request, httpAction: HttpAction) {
        this.req = req;
        this.httpAction = httpAction;
    }


    /**
     * This method validates the required fields of the body JSON.
     * 
     * @param {string[] | null} listRequiredFields - The list of required fields.
     * @return {Boolean} - Returns true if all the required fields are present, false otherwise.
     */
    public validateRequiredFields(listRequiredFields: string[] | null, fieldNames: string[] | null = null): Boolean {
        // Initialize a flag to track if all required fields are present
        let haveAllRequiredFields = true;
        // The stable codes of what is missing (data.errors); a route that did not say its field names answers "body"
        const missing: string[] = [];

        // Check if the list of required fields is not null
        if (listRequiredFields != null) {
            // Iterate over each required field
            listRequiredFields.forEach((requiredField, index) => {
                // A required field that is missing, or empty (a name of only spaces is no name)
                if (requiredField == undefined || (typeof requiredField === "string" && requiredField.trim() === "")) {
                    haveAllRequiredFields = false;
                    missing.push(fieldNames?.[index] || "body");
                }
            });
        } else {
            // If the list of required fields is null, return an error indicating incomplete request body
            this.httpAction.validationError(ConstMessagesJson.INCOMPLETE_BODY_REQUEST, requiredFields(["body"]));
        }

        // If haveAllRequiredFields is still true, return an error indicating missing required fields
        if (!haveAllRequiredFields) {
            this.httpAction.validationError(ConstMessagesJson.REQUIRED_FIELDS, requiredFields([...new Set(missing)]));
        }

        // Return the status of haveAllRequiredFields
        return haveAllRequiredFields;
    }
   

    /**
     * This function validates multiple regular expressions.
     * It iterates over a list of regular expressions and their corresponding values.
     * For each pair, it checks if the value matches the regular expression.
     * If there is a mismatch, it returns an error object.
     * If all values match the regular expressions, it returns null.
     * 
     * This function is only executed in production mode (i.e., when the server is not in debugging mode).
     *
     * @param {Array<[string, string]> | null} listRegex - An array of tuples containing the name of the regular expression and the value to be validated.
     * @return {Object | null} Returns an error object if there is a mismatch, otherwise returns null.
     */
    public validateMultipleRegex(listRegex: [string, string][] | null) {

        // Validate just in production
        if (listRegex != null) {
            
            for (const [listKey, value] of listRegex) {
                // The password has its own policy (AUTH.PASSWORD_POLICY): GenericValidation.validatePasswordPolicy checks it
                if (listKey === ConstRegex.PASSWORD_REQUIRED_REGEX) continue;
                // Get the regular expression object based on the name
                const regexObject = getRegex(listKey);
               
                // Fields that are not sent are not validated (use the required fields for that)
                if (value !== null && value !== undefined) {
                    if (!regexObject) {
                        // A regex name that does not exist in regex.json is a configuration error
                        this.httpAction.dynamicError(ConstStatusJson.ERROR, ConstMessagesJson.ERROR_GENERAL);
                        return false;
                    }

                    // Validate the word, if there is an error, validate the regex and return an error validation
                    const regexResult = this.validateRegex(String(value), regexObject, listKey);
                    // Anything but true means the error response was already sent
                    if (regexResult !== true) {
                        return false;
                    }
                }
            }
            
            return true;
        } else {
            return true;
        }
    };




  // VALIDATIONS.TS

/**
 * Validates multiple regex rules against a list of [regexKey, value] pairs.
 * Returns true if all pass, or the error message of the first failure.
 */
public validateMultipleRegexPerItem(
    listRegex: [string, string][] | null
  ): true | string {
    if (!listRegex || listRegex.length === 0) {
      // No rules to check
      return true;
    }
  
    for (const [regexKey, value] of listRegex) {
      // The password has its own policy (AUTH.PASSWORD_POLICY)
      if (regexKey === ConstRegex.PASSWORD_REQUIRED_REGEX) continue;
      const rule = getRegex(regexKey);
      if (!toRegExp(rule).test(value)) {
        // Return the error message (do NOT send HTTP here)
        return rule.message;
      }
    }
  
    // All passed
    return true;
  }
  


    /**
     * This function validates the format of the current string.
     * It creates a regular expression object and checks if the validation word
     * matches the regular expression. If it does, it returns null, indicating
     * a valid format. Otherwise, it returns an error object with a specific status
     * code and message.
     *
     * @param {string} validationWord - The word to be validated.
     * @param {RegexObject} rule - The entry of regex.json: the pattern, its flags and the error message returned if the validation fails.
     * @return {object | null} - Returns null if the validation is successful, otherwise an error object.
     */
    private validateRegex(validationWord: string, rule: RegexObject, ruleName: string = ""): ServerResponse | boolean {
        // Create a regular expression object using the pattern (and flags) of the rule.
        const regex = toRegExp(rule);

        // Check if the validation word is not null or undefined and if it matches the regular expression.
        if (validationWord && regex.test(validationWord)) {
            // Valid format.
            return true;
        } else {
            // The message of the rule is the text itself (it says what the value needs), not the key of a message
            // data.errors: the field is the one the rule is named after (EMAIL_REGEX -> email), the code is "format"
            return this.httpAction.dynamicErrorMessageDirectly(ConstStatusJson.REGEX, rule.message, fieldErrorsData([fieldError(fieldOfRule(ruleName), "format")]));
        }
    }



    /**
     * This function validates if the JWT exists and if it is required and if the user has authorization to perform the action.
     * It is used in the Start Middleware.
     *
     * @return {JWTObject | null} The decoded JWT object if the validation is successful, otherwise null.
     */
    public async validateRequireJWT(): Promise<JWTObject | null> {
        let returnJwt : JWTObject | null = null;

        try {
            // Check if the request headers exist
            if (!this.req.headers) {
                // If the headers are incomplete, return an error
                this.httpAction.validationError(ConstMessagesJson.INCOMPLETE_HEADER_REQUEST);
            } else {
                // Validate authorization
                if (!this.req.headers[ConstGeneral.HEADER_AUTH]) {
                    // No session at all: an authentication problem (401), the same answer a client gets for an expired one
                    this.httpAction.unauthorizedError(ConstMessagesJson.SESSION_REQUIRED);
                } else {
                    const jwtAuth = this.req.headers[ConstGeneral.HEADER_AUTH];

                    if (typeof jwtAuth !== 'string') {
                        // If the token is invalid, return an unauthorized error
                        this.httpAction.unauthorizedError(ConstMessagesJson.SESSION_INVALID);
                    } else {
                        // "Bearer <token>" and "<token>" are the same token (the blacklist too)
                        const token = normalizeToken(jwtAuth);

                        // Verify the token (signature, algorithm and expiry) with the main secret first:
                        // only a valid token costs a look at the revocations (shared by every process)
                        const decoded = token === "" ? null : JWTService.verifyAccessToken(token);

                        if (decoded === null || await isAccessTokenRevoked(token, decoded.id, decoded.iat, decoded.sid)) {
                            // Invalid, expired, logged out, its session closed, or signed before the sessions of the user were closed.
                            // A session closed on purpose (from another device, by an administrator...) says why: the sign-in page tells it
                            const why = decoded === null ? null : await closedSessionNotice(decoded.sid, decoded.id);
                            if (why === null) this.httpAction.unauthorizedError(ConstMessagesJson.SESSION_INVALID);
                            else this.httpAction.dynamicErrorMessageDirectly(ConstStatusJson.UNAUTHORIZED, getMessage(ConstMessagesJson.SESSION_INVALID), { reason: why });
                        } else {
                            // In multi-tenant mode the role of the request is the one in its organization
                            returnJwt = requestIdentityOf(decoded);
                            // The last activity of its session (written at most every SESSIONS.ACTIVITY_WRITE_SECONDS)
                            touchSessionActivity(decoded.sid);
                        }
                    }
                }
            }
        } catch (error: any) {
            // If there is an error during the validation process, return a general error
            this.httpAction.generalError(error, "validateRequireJWT", "Validations");
        }

        return returnJwt;
    }
    


    /**
     * This function validates the required API key.
     * It checks if the API key is present in the request headers.
     * If the API key is present, it compares it with the secret API key stored in the configuration.
     * If the API keys match, it returns `true`.
     * Otherwise, it throws an unauthorized error.
     *
     * @return {boolean | null} Returns `true` if the API keys match, otherwise `null`.
     * @throws {HttpError} Throws an unauthorized error if the API keys do not match.
     */
    public validateRequireSecretApiKey(): boolean | null {
        const config = ConfigManager.getInstance().getConfig();
        let varReturn = null; // Initialize variable to store the return value

        try {
            // Check if the request headers contain the API key
            if (!this.req.headers) {
                // If the request headers are missing, throw a validation error
                this.httpAction.validationError(ConstMessagesJson.INCOMPLETE_HEADER_REQUEST);
            } else {
                // Validate the authorization
                if (!this.req.headers[ConstGeneral.HEADER_API_KEY]) {
                    // If the API key is missing, throw a validation error
                    this.httpAction.validationError(ConstMessagesJson.INCOMPLETE_HEADER_REQUEST);
                } else {
                    // Extract the API key from the request headers
                    const xApiKey = this.req.headers[ConstGeneral.HEADER_API_KEY];

                    try {
                        // The main key opens every route; a scoped key (SERVER.SCOPED_API_KEYS) only its routes.
                        // Compared in constant time.
                        const matched = apiKeyMatch(xApiKey, this.req.path, config.SERVER);
                        if (matched !== null) {
                            // The id of the key (never its value) goes to the logs and the audit of the request
                            if (this.req.res) this.req.res.locals.apiKeyId = matched.id;
                            varReturn = true; // If the API keys match, set the return value to true
                        } else {
                            // If the API keys do not match, throw an unauthorized error
                            this.httpAction.unauthorizedError(ConstMessagesJson.INVALID_API_KEY);
                        }

                    } catch (error) {
                        // If there is an error while comparing the API keys, throw an unauthorized error
                        this.httpAction.unauthorizedError(ConstMessagesJson.INVALID_API_KEY);
                    }
                }
            }
        } catch (error: any) {
            // If there is an error during the validation process, throw a general error
            this.httpAction.generalError(error, "validateRequireSecretApiKey", "Validations");
        }

        return varReturn; // Return the result of the validation
    }
    

    /**
     * This function validates the ID from the query string.
     * It checks if the ID is present in the query string and if it can be parsed as a number.
     * If the ID is valid, it returns the parsed number.
     * Otherwise, it returns null.
     *
     * @return {number | null} The parsed number if the ID is valid, otherwise null.
     */
    public validateIdFromQuery() : number | string | null {
        try {
            // Initialize the ID variable to null
            let id: number | string | null = null;

            // Check if the ID is present in the query string
            if (this.req.query[ConstGeneral.ID] != undefined) {
                // Try to parse the ID from the query string as a number

                if (!isNaN(Number(this.req.query[ConstGeneral.ID]))) {
                    id = parseInt(this.req.query[ConstGeneral.ID] as string, 10);
                } else {
                    id = this.req.query[ConstGeneral.ID] as string;
                }
            }

            // Return the parsed ID or null if it is not valid
            return id;

        } catch (error: any) {
            // Return null if there is an error parsing the ID
            return null;
        } 
    }
   

    /**
     * Validates the code from the query string.
     * Checks if the code is present in the query string and returns it.
     * If the code is not present or cannot be parsed, it returns null.
     *
     * @return {string | null} The code if it is valid, otherwise null.
     */
    public validateCodeFromQuery() : string | null {
        try {
            // Initialize the code variable to null
            let code: string | null = null;

            // Check if the code is present in the query string
            if (this.req.query[ConstGeneral.CODE] != undefined) {
                // Parse the code from the query string
                code = this.req.query[ConstGeneral.CODE] as string;
            }

            // Return the code if it is valid, otherwise null
            return code;

        } catch (error: any) {
            // Return null if there is an error parsing the code
            return null;
        } 
    }




  
}