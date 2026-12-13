import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { FieldError, FieldErrorCode, FieldErrorParams, fieldError } from "@TenshiJS/errors/FieldErrors";

/**
 * A request of the AI module that cannot be served as it is (a missing or too long field, an id that
 * does not exist for this user). Its message is English, for developers; the stable codes of a validation
 * are in `fieldErrors` (they answer as data.errors).
 */
export class AIRequestError extends Error {
    /** A status of statusResponse.json (VALIDATIONS = 400, NOT_FOUND = 404) */
    readonly status: string;
    /** The stable codes of a validation error (data.errors) */
    fieldErrors: FieldError[] = [];

    constructor(status: string, message: string) {
        super(message);
        this.name = "AIRequestError";
        this.status = status;
    }

    /** A validation error; [field] and [code] are the stable part (the message is for developers). */
    static invalid(message: string, field?: string, code: FieldErrorCode = "invalid", params?: FieldErrorParams): AIRequestError {
        const error = new AIRequestError(ConstStatusJson.VALIDATIONS, message);
        if (field !== undefined) error.fieldErrors = [fieldError(field, code, params)];
        return error;
    }

    static notFound(what: string): AIRequestError {
        return new AIRequestError(ConstStatusJson.NOT_FOUND, `${what} not found`);
    }

    /** It cannot be done in the state the platform is in (409). */
    static conflict(message: string): AIRequestError {
        return new AIRequestError(ConstStatusJson.CONFLICT, message);
    }

    /** The user is known but may not read or do this (403). */
    static forbidden(message: string): AIRequestError {
        return new AIRequestError(ConstStatusJson.FORBIDDEN, message);
    }
}
