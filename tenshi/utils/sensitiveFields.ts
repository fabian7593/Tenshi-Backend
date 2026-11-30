import ConfigManager, { DEFAULT_AUDIT_MASK_FIELDS } from "tenshi/config/ConfigManager";

/*
    Fields whose values must never be stored or published as they are: passwords, tokens, secrets,
    the two-factor columns... The audit (audit_logs.changes) and the entity events mask them.

    AUDIT.MASK_FIELDS decides which ones (case is ignored):
      - "password"     masks every field whose name CONTAINS "password" (password, new_password...)
      - "two_factor_*" masks every field whose name STARTS WITH "two_factor_"
    The list of the configuration replaces DEFAULT_MASK_FIELDS; keep the defaults when you add yours.
*/

/** Used when the configuration has no AUDIT.MASK_FIELDS. */
export const DEFAULT_MASK_FIELDS: ReadonlyArray<string> = DEFAULT_AUDIT_MASK_FIELDS;

/** What a masked value becomes. */
export const MASKED_VALUE = "***";

/** The fields of AUDIT.MASK_FIELDS (the defaults when the configuration has none). */
export function configuredMaskFields(): string[] {
    try {
        const fields = ConfigManager.getInstance().getConfig().AUDIT?.MASK_FIELDS;
        return Array.isArray(fields) && fields.length > 0 ? fields.map(String) : [...DEFAULT_MASK_FIELDS];
    } catch {
        return [...DEFAULT_MASK_FIELDS];
    }
}

/** Whether the field [name] must be masked with these [fields]. */
export function isSensitiveField(name: string, fields: ReadonlyArray<string> = configuredMaskFields()): boolean {
    const lower = String(name ?? "").toLowerCase();
    return fields.some(rawEntry => {
        const entry = String(rawEntry).trim().toLowerCase();
        if (entry === "") return false;
        if (entry.endsWith("*")) {
            return lower.startsWith(entry.slice(0, -1));
        }
        return lower.includes(entry);
    });
}

/**
 * A copy of [value] where every sensitive field (at any depth) is "***".
 * Dates become ISO texts; functions are dropped; cycles are cut.
 */
export function maskSensitiveFields<T>(value: T, fields: ReadonlyArray<string> = configuredMaskFields()): T {
    const seen = new WeakSet<object>();

    const visit = (current: any): any => {
        if (current === null || current === undefined) return current;
        if (current instanceof Date) return Number.isNaN(current.getTime()) ? null : current.toISOString();
        if (typeof current === "function") return undefined;
        if (typeof current !== "object") return current;
        if (Buffer.isBuffer(current)) return `[${current.length} bytes]`;
        if (seen.has(current)) return "[circular]";
        seen.add(current);

        if (Array.isArray(current)) {
            return current.map(visit);
        }
        const copy: Record<string, unknown> = {};
        for (const [key, inner] of Object.entries(current)) {
            if (isSensitiveField(key, fields)) {
                copy[key] = inner === null || inner === undefined ? inner : MASKED_VALUE;
            } else {
                const visited = visit(inner);
                if (visited !== undefined) copy[key] = visited;
            }
        }
        return copy;
    };

    return visit(value);
}
