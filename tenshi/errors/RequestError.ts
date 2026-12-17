import { ConstStatusJson } from "tenshi/consts/Const";
import { FieldError, FieldErrorCode, FieldErrorParams, fieldError } from "tenshi/errors/FieldErrors";

/**
 * A request that cannot be served as it is (a missing or too long field, an id that does not exist for this user). Its
 * message is English, for developers; the stable codes of a validation are in `fieldErrors` (they answer as data.errors),
 * and what a screen must tell apart, in `data` ({ reason }). Each module has its own class (AIRequestError, ReportError), so
 * its table of rules answers only its own.
 */
export class RequestError extends Error {
    /** A status of statusResponse.json (VALIDATIONS = 400, NOT_FOUND = 404) */
    readonly status: string;
    /** The stable codes of a validation error (data.errors) */
    fieldErrors: FieldError[] = [];
    /** What the answer carries besides them ({ reason, kind }), or null */
    data: Record<string, unknown> | null = null;

    constructor(status: string, message: string) {
        super(message);
        this.name = new.target.name;
        this.status = status;
    }

    /** A validation error; [field] and [code] are the stable part (the message is for developers). */
    static invalid<T extends RequestError>(this: ErrorOf<T>, message: string, field?: string, code: FieldErrorCode = "invalid", params?: FieldErrorParams): T {
        const error = new this(ConstStatusJson.VALIDATIONS, message);
        if (field !== undefined) error.fieldErrors = [fieldError(field, code, params)];
        return error;
    }

    /** The same error with [data] in its answer ({ reason: "knowledge_locked", kind: "web" }). */
    with(data: Record<string, unknown>): this {
        this.data = { ...(this.data ?? {}), ...data };
        return this;
    }

    static notFound<T extends RequestError>(this: ErrorOf<T>, what: string): T {
        return new this(ConstStatusJson.NOT_FOUND, `${what} not found`);
    }

    /** It cannot be done in the state the platform is in (409). */
    static conflict<T extends RequestError>(this: ErrorOf<T>, message: string): T {
        return new this(ConstStatusJson.CONFLICT, message);
    }

    /** The user is known but may not read or do this (403). */
    static forbidden<T extends RequestError>(this: ErrorOf<T>, message: string): T {
        return new this(ConstStatusJson.FORBIDDEN, message);
    }
}

type ErrorOf<T> = new (status: string, message: string) => T;
