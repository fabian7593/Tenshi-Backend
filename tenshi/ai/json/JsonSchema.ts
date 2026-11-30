/*
    A small JSON Schema validator (no dependency) for what models are asked to produce: the
    arguments of a tool and the structured outputs. It covers the common keywords; any other keyword
    is accepted and ignored (the providers that understand it still receive the whole schema).

    Why validate at all when the provider has a "JSON mode"? Because models still make mistakes
    (a missing field, a number as text, a value out of the enum), above all small local models.
    The code checks every answer; the model never gets the last word.
*/

export type JsonSchemaType = "string" | "number" | "integer" | "boolean" | "object" | "array" | "null";

export interface JsonSchema {
    type?: JsonSchemaType | JsonSchemaType[];
    description?: string;
    properties?: Record<string, JsonSchema>;
    required?: string[];
    /** false = no other properties than the ones of `properties` */
    additionalProperties?: boolean;
    items?: JsonSchema;
    enum?: Array<string | number | boolean | null>;
    const?: unknown;
    minLength?: number;
    maxLength?: number;
    /** A regular expression the text must match */
    pattern?: string;
    minimum?: number;
    maximum?: number;
    minItems?: number;
    maxItems?: number;
    /** Other keywords (format, title, $schema...) are accepted and not checked */
    [keyword: string]: unknown;
}

/** The JSON type of a value ("integer" is also a "number"). */
function typeOf(value: unknown): JsonSchemaType {
    if (value === null) return "null";
    if (Array.isArray(value)) return "array";
    if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
    return typeof value as JsonSchemaType;
}

function matchesType(value: unknown, expected: JsonSchemaType): boolean {
    const actual = typeOf(value);
    if (expected === "number") return actual === "number" || actual === "integer";
    return actual === expected;
}

/**
 * The problems of [value] against [schema], one text per problem ("$.tags[1]: must be a string").
 * An empty list means the value is valid.
 */
export function validateJsonSchema(value: unknown, schema: JsonSchema, path: string = "$"): string[] {
    const problems: string[] = [];

    if (schema.type !== undefined) {
        const types = Array.isArray(schema.type) ? schema.type : [schema.type];
        if (!types.some(type => matchesType(value, type))) {
            problems.push(`${path}: must be ${types.join(" or ")} (it is ${typeOf(value)})`);
            // Wrong type: the other keywords would only add noise
            return problems;
        }
    }

    if (schema.enum !== undefined && !schema.enum.some(option => option === value)) {
        problems.push(`${path}: must be one of ${schema.enum.map(option => JSON.stringify(option)).join(", ")}`);
    }
    if (schema.const !== undefined && JSON.stringify(schema.const) !== JSON.stringify(value)) {
        problems.push(`${path}: must be ${JSON.stringify(schema.const)}`);
    }

    if (typeof value === "string") {
        problems.push(...stringProblems(value, schema, path));
    } else if (typeof value === "number") {
        problems.push(...numberProblems(value, schema, path));
    } else if (Array.isArray(value)) {
        problems.push(...arrayProblems(value, schema, path));
    } else if (value !== null && typeof value === "object") {
        problems.push(...objectProblems(value as Record<string, unknown>, schema, path));
    }
    return problems;
}

function stringProblems(value: string, schema: JsonSchema, path: string): string[] {
    const problems: string[] = [];
    if (schema.minLength !== undefined && value.length < schema.minLength) {
        problems.push(`${path}: must have at least ${schema.minLength} characters`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
        problems.push(`${path}: must have at most ${schema.maxLength} characters`);
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
        problems.push(`${path}: must match ${schema.pattern}`);
    }
    return problems;
}

function numberProblems(value: number, schema: JsonSchema, path: string): string[] {
    const problems: string[] = [];
    if (schema.minimum !== undefined && value < schema.minimum) {
        problems.push(`${path}: must be >= ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
        problems.push(`${path}: must be <= ${schema.maximum}`);
    }
    return problems;
}

function arrayProblems(value: unknown[], schema: JsonSchema, path: string): string[] {
    const problems: string[] = [];
    if (schema.minItems !== undefined && value.length < schema.minItems) {
        problems.push(`${path}: must have at least ${schema.minItems} item(s)`);
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
        problems.push(`${path}: must have at most ${schema.maxItems} item(s)`);
    }
    if (schema.items) {
        value.forEach((item, index) => problems.push(...validateJsonSchema(item, schema.items!, `${path}[${index}]`)));
    }
    return problems;
}

function objectProblems(value: Record<string, unknown>, schema: JsonSchema, path: string): string[] {
    const problems: string[] = [];
    for (const name of schema.required ?? []) {
        if (value[name] === undefined) {
            problems.push(`${path}.${name}: is required`);
        }
    }
    const properties = schema.properties ?? {};
    for (const [name, propertySchema] of Object.entries(properties)) {
        if (value[name] !== undefined) {
            problems.push(...validateJsonSchema(value[name], propertySchema, `${path}.${name}`));
        }
    }
    if (schema.additionalProperties === false) {
        for (const name of Object.keys(value)) {
            if (!(name in properties)) {
                problems.push(`${path}.${name}: is not allowed`);
            }
        }
    }
    return problems;
}

/**
 * A short description of a schema for a prompt ("{ title: string, priority: "low" | "high" }").
 * Small models follow a compact example better than a long JSON schema.
 */
export function describeSchema(schema: JsonSchema): string {
    if (schema.enum) return schema.enum.map(option => JSON.stringify(option)).join(" | ");
    const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
    if (types.includes("object") || schema.properties) {
        const required = new Set(schema.required ?? []);
        const fields = Object.entries(schema.properties ?? {})
            .map(([name, property]) => `${name}${required.has(name) ? "" : "?"}: ${describeSchema(property)}`);
        return `{ ${fields.join(", ")} }`;
    }
    if (types.includes("array")) {
        return `${schema.items ? describeSchema(schema.items) : "unknown"}[]`;
    }
    return types.length > 0 ? types.join(" | ") : "unknown";
}
