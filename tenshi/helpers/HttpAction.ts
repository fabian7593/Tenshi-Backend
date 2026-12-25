import { Response } from 'express';
import { insertLogBackend  } from 'tenshi/utils/logsUtils';
import { responseStruct, structPagination } from 'tenshi/objects/BodyResObject'
import { databaseAnswerOf, sentFieldsOf } from 'tenshi/errors/DatabaseErrorCodes';
import { getStatus, getMessage } from 'tenshi/utils/jsonUtils';
import { errorReferenceText, maskSecretsForLog, newErrorReference } from 'tenshi/utils/httpUtils';
import { FieldError, fieldError, fieldErrorsData, fieldErrorsOf } from 'tenshi/errors/FieldErrors';
import {  ConstStatusJson, ConstGeneral, ConstMessagesJson } from "tenshi/consts/Const";

/*
    HttpAction is a class for return res status for success and general errors
    This class obtain the data from statusResponse.json &&
    Return to the front end the response struct object with the respective status
    Some of those methods are aync

    Server errors (generalError, databaseError) never send the technical text to the client:
    the client gets a generic message and an error reference; the full text (masked) goes to
    the server log with that reference.
*/
export default class HttpAction{
    private res: Response;

    constructor(res: Response) {
        this.res = res;
    }

    /** The text of the message [key]. The API speaks English only: `info` is for developers, the client reads the stable codes. */
    messageOf(key: string): string {
        return getMessage(key);
    }

    /** Sends the JSON envelope, unless an answer was already sent for this request. */
    private send(httpStatus: number, body: any) {
        if (this.res.headersSent) {
            return this.res;
        }
        return this.res.status(httpStatus).json(body);
    }

    getHtml(htmlContent : string){
        if (this.res.headersSent) {
            return this.res;
        }
        this.res.header(ConstGeneral.HEADER_TYPE, ConstGeneral.HEADER_HTML);
        return this.res.send(htmlContent);
    }

    successAction(responseJson : any | null, message : string,  pagination: structPagination | null = null) {
        const status = getStatus(ConstStatusJson.SUCCESS);
        return this.send(status.httpStatus,
            responseStruct(status, responseJson, this.messageOf(message), pagination)
        );
    }

    /** A missing or wrong URL parameter. [errors]: the stable codes (data.errors), e.g. [{ field: "id", code: "required" }]. */
    paramsError(errors: FieldError[] = [fieldError("id", "required")]) {
        // Get the message
        const status = getStatus(ConstStatusJson.VALIDATIONS);
        const message = this.messageOf(ConstMessagesJson.REQUIRED_URL_PARAMS);
        return this.send(status.httpStatus,
            responseStruct(status, errors.length > 0 ? fieldErrorsData(errors) : null, message)
        );
    }

    /** An error with a message written for the client, and optionally data (the credits of a 402). */
    dynamicErrorMessageDirectly(statusCode : string , errorMessage : string = "", data: any = null) {
        // Get the message
        const status = getStatus(statusCode) ?? getStatus(ConstStatusJson.ERROR);
        return this.send(status.httpStatus,
            responseStruct(status, data, errorMessage)
        );
    }

    dynamicError(statusCode : string , errorMessage : string = "") {
        // Get the message
        const status = getStatus(statusCode) ?? getStatus(ConstStatusJson.ERROR);
        return this.send(status.httpStatus,
            responseStruct(status, null, this.messageOf(errorMessage))
        );
    }

    /**
     * A2b (multi-tenant): a query of a tenant entity without an organization chosen is the client's
     * to fix (POST /me/organization), never a server error: 403 TENANT_REQUIRED.
     */
    private tenantRequired(error: any) {
        if (error?.name === "TenantRequiredError") {
            return this.forbiddenError(ConstMessagesJson.TENANT_REQUIRED);
        }
        return null;
    }

    /** 400 with data.errors when a row has a value its field does not accept (tenshi/entity/FieldValues.ts): nothing failed, so nothing is logged. */
    private fieldValueRefused(error: any) {
        if (error?.name === "FieldValueError") {
            return this.validationError(ConstMessagesJson.INVALID_FIELDS, fieldErrorsOf(error));
        }
        return null;
    }

    async generalError(error : any, method : string = "", controller : string = "", id : string | null = null) {
        const tenantAnswer = this.tenantRequired(error) ?? this.fieldValueRefused(error);
        if (tenantAnswer !== null) {
            return tenantAnswer;
        }
        const status = getStatus(ConstStatusJson.ERROR);
        const reference = newErrorReference();
        const technicalText = maskSecretsForLog(String(error?.message ?? error));

        await insertLogBackend(method, controller, `[ref ${reference}] ${technicalText}`,
                            status.httpStatus, ConstStatusJson.ERROR, id,
                            getMessage(ConstMessagesJson.ERROR_GENERAL));

        return this.send(status.httpStatus,
            responseStruct(status, errorReferenceText(reference), this.messageOf(ConstMessagesJson.ERROR_GENERAL))
        );
    }

    async databaseError(error : any, id: string | null = null, method : string = "", controller : string = "") {
        const tenantAnswer = this.tenantRequired(error) ?? this.fieldValueRefused(error);
        if (tenantAnswer !== null) {
            return tenantAnswer;
        }
        const status = getStatus(ConstStatusJson.ERROR);
        const reference = newErrorReference();
        const rawText = error?.message !== undefined ? error.message : error;
        const technicalText = maskSecretsForLog(String(rawText));

        await insertLogBackend(method, controller, `[ref ${reference}] ${technicalText}`,
                        status.httpStatus, ConstMessagesJson.DATA_BASE_ERROR, id,
                        getMessage(ConstMessagesJson.DATA_BASE_ERROR));

        // A known SQL error becomes OUR stable code (duplicate on a field of the request, or reason "conflict"...):
        // the engine's errno, sqlstate, index, table and column names go only to the log. Anything else answers
        // the generic error with the reference.
        const known = databaseAnswerOf(error, sentFieldsOf((this.res as any).req));
        if (known !== null) {
            const knownStatus = getStatus(known.status);
            return this.send(knownStatus.httpStatus, responseStruct(knownStatus, known.data, this.messageOf(ConstMessagesJson.DATA_BASE_ERROR)));
        }

        return this.send(status.httpStatus,
            responseStruct(status, errorReferenceText(reference), this.messageOf(ConstMessagesJson.DATA_BASE_ERROR))
        );
    }

    unauthorizedError(errorName:string){
      const status = getStatus(ConstStatusJson.UNAUTHORIZED);
      const message = this.messageOf(errorName);
      return this.send(status.httpStatus,
          responseStruct(status, null, message)
      );
    }

    /**
     * 403: the user is known (valid JWT) but may not do this (a role without the permission, a row
     * of another user). 401 (unauthorizedError) is for requests without a valid identity.
     */
    forbiddenError(errorName:string){
      const status = getStatus(ConstStatusJson.FORBIDDEN);
      const message = this.messageOf(errorName);
      return this.send(status.httpStatus,
          responseStruct(status, null, message)
      );
    }

    /** A 400. [errors]: the stable codes of what is wrong (data.errors); a validation without a field says none. */
    validationError(errorName:string, errors: FieldError[] = []){
        const status = getStatus(ConstStatusJson.VALIDATIONS);
        const message = this.messageOf(errorName);
        return this.send(status.httpStatus,
            responseStruct(status, errors.length > 0 ? fieldErrorsData(errors) : null, message)
        );
      }
}
