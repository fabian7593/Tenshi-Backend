import type { JsonSchema } from "tenshi/openapi/RouteRegistry";

/*
    Examples for the OpenAPI document (Tenshi 2.1): every operation carries an example of its request body and of its answer,
    so a client can build a mock backend (the end to end tests of a web) and its contract tests from the document alone.

    Where a route says what it sends (describe({ example, responseExample }), taken from what the guides document) that is
    the example; otherwise it is made from the schema: texts are "<field>", numbers 0, dates 2026-01-01, an enum its first
    value. The Postman collection builds its bodies with the same function, so both agree.
*/

/** Finds the schema a { $ref } points to (the schemas of the document), or {}. */
export type SchemaLookup = (name: string) => JsonSchema | undefined;

const MAX_DEPTH = 4;

/** The schema behind a $ref (one level), or the schema itself. */
function resolveSchema(lookup: SchemaLookup, schema: JsonSchema | undefined): JsonSchema {
    if (schema && typeof schema.$ref === "string") return lookup(String(schema.$ref).split("/").pop() as string) ?? {};
    return schema ?? {};
}

/** Merges allOf into one object schema. */
function flatten(lookup: SchemaLookup, schema: JsonSchema | undefined, depth = 0): JsonSchema {
    const base = resolveSchema(lookup, schema);
    if (!Array.isArray(base.allOf) || depth > 5) return base;
    const merged: JsonSchema = { type: "object", properties: {}, required: [] };
    for (const part of base.allOf) {
        const flat = flatten(lookup, part, depth + 1);
        Object.assign(merged.properties, flat.properties ?? {});
        merged.required.push(...(flat.required ?? []));
    }
    return merged;
}

/** An example value for [schema]. */
export function exampleOf(lookup: SchemaLookup, schema: JsonSchema | undefined, field = "value", depth = 0): unknown {
    const flat = flatten(lookup, schema);
    if (flat.example !== undefined) return flat.example;
    if (depth > MAX_DEPTH) return null;
    const type = Array.isArray(flat.type) ? flat.type.find((item: string) => item !== "null") : flat.type;
    if (type === "object" || flat.properties) {
        return Object.fromEntries(Object.entries<JsonSchema>(flat.properties ?? {}).map(([key, value]) => [key, exampleOf(lookup, value, key, depth + 1)]));
    }
    if (type === "array") return [exampleOf(lookup, flat.items, field, depth + 1)];
    if (type === "integer" || type === "number") return 0;
    if (type === "boolean") return false;
    if (type === "string") return flat.format === "date-time" ? "2026-01-01T00:00:00.000Z" : flat.format === "date" ? "2026-01-01" : `<${field}>`;
    return null;
}

/** The answer of a route as the API sends it: the envelope of statusResponse.json with [data] (and the pagination block of a list). */
export function envelopeExample(data: unknown, info: string, paged: boolean): Record<string, unknown> {
    return {
        status: { id: 1, message: "Success", http_code: 200 },
        data,
        info,
        ...(paged ? { pagination: { total: 1, page: 1, size: 50, total_pages: 1 } } : {}),
    };
}
