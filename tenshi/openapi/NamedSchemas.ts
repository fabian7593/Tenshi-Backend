import type { JsonSchema } from "tenshi/openapi/RouteRegistry";

/*
    Named schemas of the contract (components.schemas) written by hand, for the answers a route describes with describe({ response }).

        const MEMBER = namedSchema("OrganizationMember", { type: "object", required: [...], properties: { ... } });
        this.describe("get", "/organization_member/get_all", { response: { type: "array", items: MEMBER } });

    namedSchema() returns the { $ref } to use where the schema goes. The document only keeps the named schemas some route
    points to (directly or through another one), so a module that is off leaves nothing behind. The same name always has the same
    schema (registering a name twice with another schema is a mistake that stops the start: two modules would fight over it).
*/

const registry = new Map<string, JsonSchema>();

/** Registers [schema] as components.schemas.[name] and answers the reference to it. */
export function namedSchema(name: string, schema: JsonSchema): JsonSchema {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) throw new Error(`The name of a schema must be letters, digits and _ ("${name}")`);
    const previous = registry.get(name);
    if (previous !== undefined && JSON.stringify(previous) !== JSON.stringify(schema)) {
        throw new Error(`The schema "${name}" was already registered with another definition`);
    }
    registry.set(name, schema);
    return { $ref: `#/components/schemas/${name}` };
}

const REF = /#\/components\/schemas\/([A-Za-z0-9_]+)/g;

/** The registered schemas that [documents] (the paths of the contract) point to, directly or through another registered one. */
export function usedNamedSchemas(documents: unknown, known: Record<string, unknown> = {}): Record<string, JsonSchema> {
    const used: Record<string, JsonSchema> = {};
    const queue: string[] = [JSON.stringify(documents)];
    while (queue.length > 0) {
        const text = queue.pop() as string;
        for (const match of text.matchAll(REF)) {
            const name = match[1];
            const schema = registry.get(name);
            if (schema !== undefined && used[name] === undefined && known[name] === undefined) {
                used[name] = schema;
                queue.push(JSON.stringify(schema));
            }
        }
    }
    return used;
}
