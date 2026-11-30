import type { JsonSchema } from "tenshi/ai/json/JsonSchema";
import { detectInjection } from "tenshi/ai/guardrails/UntrustedContent";
import type { RemoteTool, RemoteToolResult } from "tenshi/mcp/client/McpRemoteClient";

/*
    What an external MCP server says about its tools is NOT trusted: its name, its
    description and its input schema reach the model and the validator of the arguments, so before they
    are kept (the sync of the admin, POST /mcp/servers/:id/sync) they are checked and cleaned:

      - the name must be letters, digits, "_" or "-" (at most 40): it becomes "<server>__<name>";
      - a description with an injection ("ignore the previous instructions...", role markers) refuses
        the tool: a description is read by the model as instructions ("tool poisoning");
      - the schema keeps only the keywords of a plain data schema (types, properties, required, items,
        enum, const, limits, descriptions), at most 6 levels and 20 000 characters. "pattern" is dropped:
        a regular expression of somebody else could hang the validator (ReDoS).

    The result of a call is data too: its text goes to the model fenced as untrusted (the guardrail
    untrusted_content of the tool loop), never as instructions.
*/

/** The name of a tool of an external server. */
export const REMOTE_TOOL_NAME = /^[A-Za-z0-9_-]{1,40}$/;

/** What is kept of an allowed tool after a sync. */
export interface ToolDefinition {
    name: string;
    description: string;
    input_schema: JsonSchema;
}

const MAX_DESCRIPTION_CHARS = 1000;
const MAX_SCHEMA_CHARS = 20000;
const MAX_SCHEMA_DEPTH = 6;
const MAX_PROPERTIES = 100;
const SCHEMA_TYPES = ["string", "number", "integer", "boolean", "object", "array", "null"];
/** The keywords that are copied as they are (numbers and texts of a data schema). */
const PLAIN_KEYWORDS = ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems", "format", "title"];

function text(value: unknown, max: number): string {
    return typeof value === "string" ? value.slice(0, max) : "";
}

/** [schema] with only the keywords of a plain data schema (see the top of the file). */
export function sanitizeRemoteSchema(schema: unknown, depth: number = 0): JsonSchema {
    if (schema === null || typeof schema !== "object" || Array.isArray(schema) || depth > MAX_SCHEMA_DEPTH) return {};
    const source = schema as Record<string, any>;
    const clean: JsonSchema = {};
    const types = (Array.isArray(source.type) ? source.type : [source.type]).filter((type: unknown) => SCHEMA_TYPES.includes(type as string));
    if (types.length === 1) clean.type = types[0];
    else if (types.length > 1) clean.type = types;
    if (typeof source.description === "string") clean.description = text(source.description, 500);
    for (const keyword of PLAIN_KEYWORDS) {
        if (typeof source[keyword] === "number" || typeof source[keyword] === "string") clean[keyword] = source[keyword];
    }
    if (Array.isArray(source.enum)) {
        clean.enum = source.enum.filter((option: unknown) => option === null || ["string", "number", "boolean"].includes(typeof option)).slice(0, 100);
    }
    if (source.const !== undefined && (source.const === null || typeof source.const !== "object")) clean.const = source.const;
    if (source.properties && typeof source.properties === "object" && !Array.isArray(source.properties)) {
        clean.properties = Object.fromEntries(Object.entries(source.properties).slice(0, MAX_PROPERTIES)
            .map(([name, property]) => [name, sanitizeRemoteSchema(property, depth + 1)]));
    }
    if (Array.isArray(source.required)) clean.required = source.required.filter((name: unknown) => typeof name === "string").slice(0, MAX_PROPERTIES);
    if (source.items !== undefined) clean.items = sanitizeRemoteSchema(source.items, depth + 1);
    if (typeof source.additionalProperties === "boolean") clean.additionalProperties = source.additionalProperties;
    return clean;
}

/** Every description inside a schema (they reach the model too). */
function descriptionsOf(schema: JsonSchema): string[] {
    const found = typeof schema.description === "string" ? [schema.description] : [];
    for (const property of Object.values(schema.properties ?? {})) found.push(...descriptionsOf(property));
    if (schema.items) found.push(...descriptionsOf(schema.items));
    return found;
}

/** The definition to keep of [tool], or why it is refused. */
export function checkRemoteTool(tool: RemoteTool): { definition: ToolDefinition } | { refused: string } {
    const name = String(tool?.name ?? "");
    if (!REMOTE_TOOL_NAME.test(name)) return { refused: "its name is not letters, digits, _ or - (at most 40)" };
    const description = text(tool.description, MAX_DESCRIPTION_CHARS);
    const schema = sanitizeRemoteSchema(tool.inputSchema);
    const input_schema: JsonSchema = { ...schema, type: "object", properties: schema.properties ?? {} };
    if (JSON.stringify(input_schema).length > MAX_SCHEMA_CHARS) return { refused: `its input schema is longer than ${MAX_SCHEMA_CHARS} characters` };
    const injection = [description, ...descriptionsOf(input_schema)].flatMap(detectInjection);
    if (injection.length > 0) return { refused: `its description has instructions for the model (${[...new Set(injection)].join(", ")})` };
    return { definition: { name, description, input_schema } };
}

/** The text of a tool result for the model: its texts (and texts of embedded resources); anything else is named, never sent. */
export function remoteResultText(result: RemoteToolResult): string {
    const parts = result.content.map(item => {
        if (item?.type === "text") return String(item.text ?? "");
        if (item?.type === "resource" && typeof item.resource?.text === "string") return item.resource.text;
        return `[${String(item?.type ?? "content").slice(0, 20)} omitted]`;
    });
    if (parts.length === 0 && result.structuredContent !== undefined) return JSON.stringify(result.structuredContent);
    return parts.join("\n");
}
