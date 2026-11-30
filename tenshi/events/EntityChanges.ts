import { maskSensitiveFields } from "tenshi/utils/sensitiveFields";

/*
    What changed in an entity, for the events entity.created / entity.updated (and the audit that
    listens to them). Only the columns: a loaded relation becomes its id. Sensitive fields
    (AUDIT.MASK_FIELDS: passwords, tokens, secrets, two_factor_*) are always "***".
*/

/** A value as it is compared and stored: dates as ISO text, relations as their id. */
function plainValue(value: unknown): unknown {
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
    if (Buffer.isBuffer(value)) return `[${value.length} bytes]`;
    if (Array.isArray(value)) return value.map(plainValue);
    if (typeof value === "object") {
        // A relation (ManyToOne...): its id is enough to know which row it points to
        const id = (value as any).id;
        return id !== undefined ? id : JSON.parse(JSON.stringify(value));
    }
    if (typeof value === "function") return undefined;
    return value;
}

/** The columns of [entity] as a plain object (undefined fields are left out). */
export function entitySnapshot(entity: unknown): Record<string, unknown> {
    if (entity === null || entity === undefined || typeof entity !== "object") {
        return {};
    }
    const snapshot: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(entity as Record<string, unknown>)) {
        const plain = plainValue(value);
        if (plain !== undefined) snapshot[key] = plain;
    }
    return snapshot;
}

/** The values of a new entity, masked. */
export function createdChanges(entity: unknown): Record<string, unknown> {
    return maskSensitiveFields(entitySnapshot(entity));
}

/**
 * The fields whose value is different between [before] and [after]: { field: { from, to } }, masked.
 * A sensitive field that changed appears as "***" (we know it changed, never the values).
 */
export function updatedChanges(before: unknown, after: unknown): Record<string, { from: unknown; to: unknown }> {
    const old = entitySnapshot(before);
    const current = entitySnapshot(after);
    const changes: Record<string, { from: unknown; to: unknown }> = {};

    for (const key of new Set([...Object.keys(old), ...Object.keys(current)])) {
        const from = old[key] ?? null;
        const to = current[key] ?? null;
        // Numbers may come back as text from the driver (decimal, bigint): compare the texts
        if (JSON.stringify(from) !== JSON.stringify(to) && String(from) !== String(to)) {
            changes[key] = { from, to };
        }
    }
    return maskSensitiveFields(changes);
}
