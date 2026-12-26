import { getMetadataArgsStorage } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";
import type { JsonSchema } from "tenshi/openapi/RouteRegistry";
import { choicesOf, FieldChoices } from "tenshi/entity/FieldValues";
import { writtenOptionsOf } from "tenshi/persistance/Dialect/EntityTypes";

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

/**
 * What an entity says about its fields in the contract (OpenAPI). It is ONE place per entity: a static property
 * `apiDocs` on the class, next to its columns.
 *
 *   static apiDocs: EntityApiDocs = {
 *       code: { description: "Unique code of the notification. It cannot change after it was created.", example: "WELCOME" },
 *       type: { description: "...", example: "GENERAL", enum: () => config.NOTIFICATIONS.TYPES },   // a list or a function that gives it
 *   };
 *
 * `editExcludes` lists the fields the edit (PUT/PATCH) body does not carry (they are read only after creating), so the
 * front end shows them as read only. A field without docs gets the example the schema makes up ("<field>").
 */
export interface FieldApiDoc {
    /** Short and clear, in English */
    description?: string;
    /** A real value, not a marker */
    example?: unknown;
    /** The values it accepts (a function is read each time the contract is built: the list may come from the configuration) */
    enum?: string[] | (() => string[]);
    /** The API never accepts it in a body: only answers carry it */
    readOnly?: boolean;
}
export interface EntityApiDocs {
    fields: Record<string, FieldApiDoc>;
    /** Fields the edit body does not carry */
    editExcludes?: string[];
    /** The fields of the answers that are not columns (the DTO works them out): their whole schema */
    computed?: Record<string, JsonSchema>;
    /** What a person calls its rows, when the name of the class does not say it well (see resourceNames) */
    names?: ResourceNames;
}

/** The name of a resource in the contract, in English: one row and a list of them. */
export interface ResourceNames {
    one: string;
    many: string;
}

function pluralOf(name: string): string {
    if (/[^aeiou]y$/.test(name)) return `${name.slice(0, -1)}ies`;
    return /(s|x|ch|sh)$/.test(name) ? `${name}es` : `${name}s`;
}

/** What a person calls the rows of [entity]: the names it declares, else its class in words ("SemanticNote": "Semantic note", "Semantic notes"). */
export function resourceNames(entity: Function): ResourceNames {
    const declared = apiDocsOf(entity)?.names;
    if (declared) return declared;
    const words = entity.name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().replace(/\bai\b/g, "AI");
    const one = words.charAt(0).toUpperCase() + words.slice(1);
    return { one, many: pluralOf(one) };
}

/** The docs an entity declares (its own `apiDocs`), or null. */
export function apiDocsOf(entity: Function): EntityApiDocs | null {
    const docs = (entity as any).apiDocs;
    return docs && typeof docs === "object" && docs.fields ? docs as EntityApiDocs : null;
}

/** [schema] with the description, the example, the enum and readOnly of [doc]. */
function withDoc(schema: JsonSchema, doc: FieldApiDoc | undefined): JsonSchema {
    if (!doc) return schema;
    const values = typeof doc.enum === "function" ? doc.enum() : doc.enum;
    return {
        ...schema,
        ...(doc.description !== undefined ? { description: doc.description } : {}),
        ...(doc.example !== undefined ? { example: doc.example } : {}),
        ...(values !== undefined ? { enum: values } : {}),
        ...(doc.readOnly === true ? { readOnly: true } : {}),
    };
}

/**
 * [schema] with the values the field accepts (the `choices` of its entity): "enum" for a fixed list, and "x-list" with the type
 * for a list of the UDC, whose options a web asks for with GET /udc/options?type=.
 */
function withChoices(schema: JsonSchema, choices: FieldChoices | undefined): JsonSchema {
    if (choices === undefined) return schema;
    return "list" in choices ? { ...schema, "x-list": choices.list } : { ...schema, enum: [...choices] };
}

const INTEGER_TYPES =new Set(["int", "integer", "tinyint", "smallint", "mediumint", "bigint", "int2", "int4", "int8"]);
const NUMBER_TYPES = new Set(["float", "double", "decimal", "real", "numeric", "double precision"]);
const TEXT_TYPES = new Set(["varchar", "char", "text", "tinytext", "mediumtext", "longtext", "uuid", "string", "character varying", "nvarchar"]);
/** Text that may take several lines (a description, some notes): "x-multiline" tells a form to give it a big box. */
const LONG_TEXT_TYPES = new Set(["text", "tinytext", "mediumtext", "longtext"]);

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
        return {
            type: "string",
            ...(typeof length === "number" && length > 0 ? { maxLength: length } : {}),
            ...(LONG_TEXT_TYPES.has(name) ? { "x-multiline": true } : {}),
        };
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

/**
 * The entity each foreign key of [owner] points to, by column name: { service_id: "BarberService" }. The contract says it in
 * "x-relation", so a web shows the name of the other row and lets a person choose it from a list, never type its id.
 */
function relationsOf(owner: Function): Map<string, string> {
    const storage = getMetadataArgsStorage();
    const found = new Map<string, string>();
    for (const join of storage.joinColumns.filter(item => item.target === owner && item.name !== undefined)) {
        const relation = storage.relations.find(item => item.target === owner && item.propertyName === join.propertyName);
        if (relation === undefined) continue;
        const target: unknown = typeof relation.type === "function" ? (relation.type as () => unknown)() : relation.type;
        const name = typeof target === "function" ? target.name : target;
        if (typeof name === "string") found.set(join.name!, name);
    }
    return found;
}

/** The fields of an entity class by property name (an empty map for anything that is not an entity). */
export function fieldsOf(entity: Function): Map<string, FieldInfo> {
    const fields = new Map<string, FieldInfo>();
    const docs = apiDocsOf(entity);
    const choices = choicesOf(entity);
    const storage = getMetadataArgsStorage();
    const generated = new Set(storage.generations.filter(item => chainOf(entity).includes(item.target as Function)).map(item => item.propertyName));
    for (const owner of chainOf(entity).reverse()) {
        const relations = relationsOf(owner);
        for (const column of storage.columns.filter(item => item.target === owner)) {
            const options: any = writtenOptionsOf(column) ?? {};
            const designType = typeof Reflect !== "undefined" && (Reflect as any).getMetadata
                ? (Reflect as any).getMetadata("design:type", owner.prototype, column.propertyName) : undefined;
            const nullable = options.nullable === true;
            // "boolean | null" reaches here as Object: the transformer says it is a boolean
            const own = options.transformer === booleanTinyint ? { type: "boolean" } : typeSchema(options.type, designType, options.length);
            const relation = relations.get(options.name ?? column.propertyName);
            const base = withDoc(withChoices(relation === undefined ? own : { ...own, "x-relation": relation }, choices[column.propertyName]), docs?.fields[column.propertyName]);
            fields.set(column.propertyName, {
                schema: nullable ? orNull(base) : base,
                required: !nullable && options.default === undefined && !generated.has(column.propertyName)
                    && options.primary !== true && options.generated === undefined,
            });
        }
    }
    return fields;
}
