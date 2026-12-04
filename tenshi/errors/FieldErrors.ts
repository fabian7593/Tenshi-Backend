/*
    FieldErrors: the one place where a validation problem gets its stable code.

    The API speaks English only and `info` is for developers. A client (the web) never shows `info`: it reads the
    stable codes and writes its own text in each language. A business rule says `data.reason`; a validation says
    `data.errors`, one entry per field:

        { "field": "name", "code": "too_long", "params": { "max": 150 } }

    Codes (a closed list, so a client can map every one of them):
      - required      the field is missing or empty
      - invalid       the value is not acceptable (wrong type, not in the list...)
      - too_long      longer than params.max
      - too_short     shorter than params.min
      - not_found     it points to something that does not exist
      - out_of_range  a number outside params.min .. params.max
      - format        the text does not have the expected format
      - duplicate     the value is already taken

    A field name is the one of the request (it is a technical name: the client shows its own label, never this name).
    Every place that builds a validation answer goes through fieldError() / FieldErrors: nothing else makes the list.
*/

export const FIELD_ERROR_CODES = ["required", "invalid", "too_long", "too_short", "not_found", "out_of_range", "format", "duplicate"] as const;
export type FieldErrorCode = typeof FIELD_ERROR_CODES[number];

/** The facts the client puts in its text: a limit, a list... never a secret. */
export type FieldErrorParams = Record<string, string | number | boolean>;

export interface FieldError {
    field: string;
    code: FieldErrorCode;
    params?: FieldErrorParams;
}

/** One field error (params are left out when empty). */
export function fieldError(field: string, code: FieldErrorCode, params?: FieldErrorParams): FieldError {
    const clean = params !== undefined && Object.keys(params).length > 0 ? params : undefined;
    return clean === undefined ? { field, code } : { field, code, params: clean };
}

/** One "required" error for each field of [fields]. */
export function requiredFields(fields: string[]): FieldError[] {
    return fields.map(field => fieldError(field, "required"));
}

/**
 * The "invalid" helper of a module: `const invalid = invalidFactory(message => new XRuleError("invalid", message));`
 * and then `throw invalid("name", "too_long", "name is required (1 to 150 characters)", { max: 150 })`.
 * The message is English and for developers; the field, the code and the params are the stable part.
 */
export function invalidFactory<E extends { withFields(...errors: FieldError[]): E }>(make: (message: string) => E) {
    return (field: string, code: FieldErrorCode, message: string, params?: FieldErrorParams): E =>
        make(message).withFields(fieldError(field, code, params));
}

/** The `data` of a validation answer. */
export function fieldErrorsData(errors: FieldError[]): { errors: FieldError[] } {
    return { errors };
}

/** The field errors of any error (the ones a RuleError carries), or an empty list. */
export function fieldErrorsOf(error: unknown): FieldError[] {
    const list = (error as { fieldErrors?: FieldError[] } | null)?.fieldErrors;
    return Array.isArray(list) ? list : [];
}
