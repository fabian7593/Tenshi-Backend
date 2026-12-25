import { config } from "@TenshiJS/index";
import { FieldError, fieldError } from "@TenshiJS/errors/FieldErrors";
import { translationsChange } from "@TenshiJS/i18n/Translations";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";

/** The largest metadata accepted, as JSON text. */
export const UDC_METADATA_MAX_BYTES = 10_000;

/**
 * The types a UDC row may have now: the ones the modules that are on declare (defineModule
 * udcLists or udcTypes) and UDC.TYPES of the configuration (read on every call: no restart needed).
 */
export function allowedUdcTypes(): string[] {
    return [...new Set([...moduleRegistry.udcTypes(), ...(config.UDC?.TYPES ?? [])])].sort();
}

/**
 * The message key of what is wrong in one row of the body (null = it is fine):
 *  - type: one of allowedUdcTypes(), or null / missing;
 *  - metadata: a JSON object of at most UDC_METADATA_MAX_BYTES, or null / missing.
 */
export function udcRowProblem(row: any): string | null {
    if (row === null || typeof row !== "object") {
        return null;
    }
    if (row.type !== undefined && row.type !== null && !allowedUdcTypes().includes(String(row.type))) {
        return ConstMessagesJson.UDC_TYPE_UNKNOWN;
    }
    if (row.metadata !== undefined && row.metadata !== null) {
        const isObject = typeof row.metadata === "object" && !Array.isArray(row.metadata);
        if (!isObject || JSON.stringify(row.metadata).length > UDC_METADATA_MAX_BYTES) {
            return ConstMessagesJson.UDC_METADATA_INVALID;
        }
    }
    return null;
}

/** The first problem of a body that is one row, a list of rows or { ids, ...changes } (null = fine). */
export function udcBodyProblem(body: any): string | null {
    const rows = Array.isArray(body) ? body : [body];
    for (const row of rows) {
        const problem = udcRowProblem(row);
        if (problem !== null) return problem;
    }
    return null;
}

/** The texts of an option that have a version per language, and how long each one may be. */
export const UDC_TEXTS = { name: 100, description: 400 };

/**
 * The fields of a body (one row, or a list of rows) that are wrong: an empty or long name, a translation the SaaS does not have.
 * The translations are left as they are stored: only the languages and the texts that were sent.
 */
export function udcFieldErrors(body: any): FieldError[] {
    const rows = Array.isArray(body) ? body : [body];
    return rows.flatMap(row => {
        if (row === null || typeof row !== "object") return [];
        const errors: FieldError[] = [];
        if (row.name !== undefined && (typeof row.name !== "string" || row.name.trim() === "")) errors.push(fieldError("name", "required"));
        else if (typeof row.name === "string" && row.name.trim().length > UDC_TEXTS.name) errors.push(fieldError("name", "too_long", { max: UDC_TEXTS.name }));
        if (row.position !== undefined && !Number.isInteger(row.position)) errors.push(fieldError("position", "invalid"));
        return [...errors, ...translationsChange(row.translations, UDC_TEXTS).errors];
    });
}
