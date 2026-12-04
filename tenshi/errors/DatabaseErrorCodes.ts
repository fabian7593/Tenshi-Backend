import { FieldError, fieldError } from "@TenshiJS/errors/FieldErrors";

/*
    DatabaseErrorCodes: a database error becomes OUR stable code, never the engine's.

    The answer must not fingerprint the engine (OWASP API8, ASVS V7.4): no errno, sqlstate, index, table or
    column name. A known error becomes a status plus `data.errors` (a field of the request) or `data.reason`;
    everything else stays the generic error with a reference. The technical text goes only to the log.

        unique violation        409  duplicate on the field of the request when it can be told, else reason "conflict"
        text too long           400  too_long on the field, else reason "invalid_value"
        required value is null  400  required on the field, else reason "invalid_value"
        reference does not exist 400 reason "invalid_reference"
        row is still referenced  409 reason "conflict"

    A field is only ever one the CLIENT SENT (a key of the request body or query): the name of a column or of an
    entity property is never returned when it is not the name of the contract.
*/

export interface DatabaseAnswer {
    /** a key of statusResponse.json */
    status: "CONFLICT" | "VALIDATIONS";
    data: { reason: string } | { errors: FieldError[] };
}

const CODES = new Set(["ER_DUP_ENTRY", "ER_DATA_TOO_LONG", "ER_BAD_NULL_ERROR", "ER_NO_REFERENCED_ROW_2", "ER_NO_REFERENCED_ROW", "ER_ROW_IS_REFERENCED_2", "ER_ROW_IS_REFERENCED"]);

/** The field of the request that [text] (the SQL message) points to: only a name the client sent counts. */
function fieldOf(text: string, sent: string[]): string | null {
    // The name of the key or the column the engine mentions ('users.IDX_users_email', 'name'); the longest name the
    // client sent that it contains wins (a short name such as "id" never matches by chance)
    const quoted = [...text.matchAll(/(?:column|key)\s+'([^']+)'/gi)].map(match => match[1].toLowerCase());
    let best: string | null = null;
    for (const name of sent) {
        if (name.length < 3 || !quoted.some(item => item.endsWith(name.toLowerCase()) || item.split(/[^a-z0-9]+/).includes(name.toLowerCase()))) continue;
        if (best === null || name.length > best.length) best = name;
    }
    return best;
}

/** The answer for a known database error, or null when it must stay the generic error. [sent]: the fields the request carried. */
export function databaseAnswerOf(error: any, sent: string[]): DatabaseAnswer | null {
    const code = typeof error?.code === "string" ? error.code : /^(ER_[A-Z0-9_]+)/.exec(String(error?.message ?? error ?? ""))?.[1] ?? "";
    if (!CODES.has(code)) return null;
    const text = String(error?.sqlMessage ?? error?.message ?? "");
    const field = fieldOf(text, sent);
    switch (code) {
        case "ER_DUP_ENTRY":
            return field !== null ? { status: "CONFLICT", data: { errors: [fieldError(field, "duplicate")] } } : { status: "CONFLICT", data: { reason: "conflict" } };
        case "ER_DATA_TOO_LONG":
            return field !== null ? { status: "VALIDATIONS", data: { errors: [fieldError(field, "too_long")] } } : { status: "VALIDATIONS", data: { reason: "invalid_value" } };
        case "ER_BAD_NULL_ERROR":
            return field !== null ? { status: "VALIDATIONS", data: { errors: [fieldError(field, "required")] } } : { status: "VALIDATIONS", data: { reason: "invalid_value" } };
        case "ER_NO_REFERENCED_ROW_2":
        case "ER_NO_REFERENCED_ROW":
            return { status: "VALIDATIONS", data: { reason: "invalid_reference" } };
        default:
            return { status: "CONFLICT", data: { reason: "conflict" } };
    }
}

/** The names of the fields a request carried (body keys and query keys), never values. */
export function sentFieldsOf(req: any): string[] {
    const keys = (value: unknown) => (value !== null && typeof value === "object" && !Array.isArray(value) ? Object.keys(value as object) : []);
    return [...keys(req?.body), ...keys(req?.query)];
}
