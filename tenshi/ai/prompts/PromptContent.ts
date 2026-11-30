import { createHash } from "crypto";
import { JsonSchema } from "tenshi/ai/json/JsonSchema";
import { findSensitive } from "tenshi/ai/guardrails/SensitiveData";
import { PromptError, TemplateVariable, templateVariables } from "tenshi/ai/prompts/PromptTemplate";

/*
    What makes one version of a prompt, the same for the database, the seed files and the
    admin routes: the template, the model and temperature it was written for and the JSON schema of its
    answer. checkPromptContent() is the one place with the rules, and promptContentHash() its fingerprint.
*/

/** A key of the registry: lowercase words split by dots ("support.reply", "rag.answer"). */
export const PROMPT_KEY = /^[a-z][a-z0-9_]*(\.[a-z0-9_-]+){0,5}$/;
export const MAX_PROMPT_KEY = 150;
/** The longest template (characters). */
export const MAX_TEMPLATE_CHARS = 100000;
export const MAX_NOTES_CHARS = 2000;

export interface PromptContent {
    template: string;
    model: string | null;
    temperature: number | null;
    outputSchema: JsonSchema | null;
}

/** A content checked, with its variables. */
export interface CheckedPromptContent extends PromptContent {
    variables: TemplateVariable[];
}

/** Whether [key] can be a key of the registry. */
export function isPromptKey(key: unknown): key is string {
    return typeof key === "string" && key.length <= MAX_PROMPT_KEY && PROMPT_KEY.test(key);
}

/** [key] when it is valid, else PromptError "invalid". */
export function checkedPromptKey(key: unknown): string {
    if (!isPromptKey(key)) {
        throw new PromptError("invalid", `The key of a prompt is lowercase words split by dots, at most ${MAX_PROMPT_KEY} characters (e.g. "support.reply")`);
    }
    return key;
}

/**
 * The content checked: a template that is not empty (its variables well written), a model of at most
 * 150 characters, a temperature from 0 to 2, a schema that is an object, and no secret inside the
 * template (a model can repeat its prompt to anybody: OWASP LLM07). Throws PromptError "invalid".
 */
export function checkPromptContent(content: { template?: unknown; model?: unknown; temperature?: unknown; outputSchema?: unknown }): CheckedPromptContent {
    const problems: string[] = [];
    const template = typeof content.template === "string" ? content.template.replace(/\r\n?/g, "\n") : "";
    if (template.trim() === "") problems.push("template must be a text that is not empty");
    if (template.length > MAX_TEMPLATE_CHARS) problems.push(`template has more than ${MAX_TEMPLATE_CHARS} characters`);

    const model = content.model === undefined || content.model === null || String(content.model).trim() === "" ? null : String(content.model).trim();
    if (model !== null && model.length > 150) problems.push("model has more than 150 characters");

    let temperature: number | null = null;
    if (content.temperature !== undefined && content.temperature !== null && content.temperature !== "") {
        temperature = Number(content.temperature);
        if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) problems.push("temperature must be a number from 0 to 2");
        // Two decimals, like the column (the hash must be the same before and after the database)
        else temperature = Math.round(temperature * 100) / 100;
    }

    const schema = content.outputSchema ?? null;
    if (schema !== null && (typeof schema !== "object" || Array.isArray(schema) ||
        (typeof (schema as JsonSchema).type !== "string" && !Array.isArray((schema as JsonSchema).type) && (schema as JsonSchema).properties === undefined))) {
        problems.push("output_schema must be a JSON schema object (with a type or properties)");
    }

    const secrets = [...new Set(findSensitive(template).map(match => match.kind))];
    if (secrets.length > 0) {
        problems.push(`the template holds a secret (${secrets.join(", ")}): pass secrets from the code, never inside a prompt (a model can repeat it)`);
    }

    let variables: TemplateVariable[] = [];
    try {
        variables = templateVariables(template);
    } catch (error: any) {
        problems.push(String(error?.message ?? error));
    }
    if (problems.length > 0) {
        throw new PromptError("invalid", `The prompt is not valid: ${problems.join("; ")}`, problems);
    }
    return { template, model, temperature, outputSchema: schema as JsonSchema | null, variables };
}

/** A JSON text with the keys of every object in order (the same content gives the same text). */
function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value !== null && typeof value === "object") {
        return `{${Object.keys(value as object).sort().map(key => `${JSON.stringify(key)}:${canonical((value as any)[key])}`).join(",")}}`;
    }
    return JSON.stringify(value ?? null);
}

/** The SHA-256 (hex) of a content: the same template, model, temperature and schema give the same hash. */
export function promptContentHash(content: PromptContent): string {
    return createHash("sha256").update(canonical({
        template: content.template, model: content.model ?? null,
        temperature: content.temperature ?? null, output_schema: content.outputSchema ?? null,
    }), "utf8").digest("hex");
}

/** A JSON text of the database as an object (null when it is empty or not JSON). */
export function parseJsonColumn<T>(text: string | null | undefined): T | null {
    if (text === null || text === undefined || text === "") return null;
    try {
        return JSON.parse(text) as T;
    } catch {
        return null;
    }
}
