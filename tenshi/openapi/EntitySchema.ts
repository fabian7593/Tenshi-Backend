import { getMetadataArgsStorage } from "typeorm";
import type { JsonSchema } from "tenshi/openapi/RouteRegistry";

/*
    JSON Schema of an entity, read from its TypeORM columns (the decorators, no database needed).
    The OpenAPI document uses it for the bodies and the answers of the routes whose DTO names the
    fields of an entity.
*/

/** What the columns of an entity say about one field. */
export interface FieldInfo {
    schema: JsonSchema;
    /** Not null, no default and not generated: the database refuses a row without it */
    required: boolean;
}

const INTEGER_TYPES = new Set(["int", "integer", "tinyint", "smallint", "mediumint", "bigint", "int2", "int4", "int8"]);
const NUMBER_TYPES = new Set(["float", "double", "decimal", "real", "numeric", "double precision"]);
const TEXT_TYPES = new Set(["varchar", "char", "text", "tinytext", "mediumtext", "longtext", "uuid", "string", "character varying", "nvarchar"]);

/** The JSON Schema of one column type (the TypeORM name, or the constructor of the TypeScript type). */
export function typeSchema(columnType: unknown, designType: unknown, length: unknown): JsonSchema {
    const name = typeof columnType === "string" ? columnType.toLowerCase()
        : typeof columnType === "function" ? columnType.name.toLowerCase() : "";
    const design = typeof designType === "function" ? designType.name : "";
    if (name === "boolean" || name === "bool" || (name === "tinyint" && design === "Boolean")) return { type: "boolean" };
    if (INTEGER_TYPES.has(name)) return { type: "integer" };
    if (NUMBER_TYPES.has(name) || name === "number") return { type: "number" };
    if (name === "date") return { type: "string", format: "date" };
    if (["datetime", "datetime2", "timestamp", "timestamptz", "time"].includes(name)) return { type: "string", format: "date-time" };
    if (TEXT_TYPES.has(name) || name === "enum" || name === "simple-enum") {
        return typeof length === "number" && length > 0 ? { type: "string", maxLength: length } : { type: "string" };
    }
    if (name === "vector") return { type: "array", items: { type: "number" } };
    if (name === "json" || name === "simple-json" || name === "jsonb") return {};
    // No usable column type: what TypeScript says about the property
    if (design === "String") return { type: "string" };
    if (design === "Number") return { type: "number" };
    if (design === "Boolean") return { type: "boolean" };
    if (design === "Date") return { type: "string", format: "date-time" };
    return {};
}

/** A schema that also accepts null. */
function orNull(schema: JsonSchema): JsonSchema {
    if (typeof schema.type === "string") return { ...schema, type: [schema.type, "null"] };
    return Object.keys(schema).length === 0 ? {} : { anyOf: [schema, { type: "null" }] };
}

/** The class and the classes it extends, the nearest first. */
function chainOf(entity: Function): Function[] {
    const chain: Function[] = [];
    for (let current: any = entity; typeof current === "function" && current !== Function.prototype; current = Object.getPrototypeOf(current)) {
        chain.push(current);
    }
    return chain;
}

/** The fields of an entity class by property name (an empty map for anything that is not an entity). */
export function fieldsOf(entity: Function): Map<string, FieldInfo> {
    const fields = new Map<string, FieldInfo>();
    const storage = getMetadataArgsStorage();
    const generated = new Set(storage.generations.filter(item => chainOf(entity).includes(item.target as Function)).map(item => item.propertyName));
    for (const owner of chainOf(entity).reverse()) {
        for (const column of storage.columns.filter(item => item.target === owner)) {
            const options: any = column.options ?? {};
            const designType = typeof Reflect !== "undefined" && (Reflect as any).getMetadata
                ? (Reflect as any).getMetadata("design:type", owner.prototype, column.propertyName) : undefined;
            const nullable = options.nullable === true;
            const base = typeSchema(options.type, designType, options.length);
            fields.set(column.propertyName, {
                schema: nullable ? orNull(base) : base,
                required: !nullable && options.default === undefined && !generated.has(column.propertyName)
                    && column.options?.primary !== true && options.generated === undefined,
            });
        }
    }
    return fields;
}
