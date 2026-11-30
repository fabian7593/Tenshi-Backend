import { config } from "@TenshiJS/index";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";

/** The largest metadata accepted, as JSON text. */
export const UDC_METADATA_MAX_BYTES = 10_000;

/**
 * The types a UDC row may have now: the ones the modules that are on declare (defineModule
 * udcTypes) and UDC.TYPES of the configuration (read on every call: no restart needed).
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
