import { fieldError } from "@TenshiJS/errors/FieldErrors";
import { Request } from "@TenshiJS/modules/index";
import { checkedPromptKey, MAX_NOTES_CHARS } from "@TenshiJS/ai/prompts/PromptContent";
import { PromptError } from "@TenshiJS/ai/prompts/PromptTemplate";

/*
    The readers of the bodies and paths of the routes of the prompts. Each one gives typed
    values or throws PromptError "invalid" with what is wrong (the routes answer 400). The rules of a
    template (variables, no secrets, schema...) are in tenshi/ai/prompts/PromptContent.ts.
*/

/** The fields of a version a body may bring (a draft edit brings only some). */
export interface VersionInput {
    template?: unknown;
    model?: unknown;
    temperature?: unknown;
    outputSchema?: unknown;
    notes?: string | null;
}

export interface ExperimentInput {
    version: number;
    percent: number;
    flag: string | null;
}

function body(req: Request): Record<string, any> {
    return req.body !== null && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
}

/** The :key of the path. */
export function keyParam(req: Request): string {
    return checkedPromptKey(String(req.params?.key ?? ""));
}

/** A whole number of at least [min] (a version, a percent). */
function wholeNumber(value: unknown, name: string, min: number, max: number): number {
    const number = Number(value);
    if (!Number.isInteger(number) || number < min || number > max) {
        throw new PromptError("invalid", `${name} must be a whole number from ${min} to ${max}`).withFields(fieldError(name, "out_of_range", { min, max }));
    }
    return number;
}

/** The :version of the path. */
export function versionParam(req: Request): number {
    return wholeNumber(req.params?.version, "version", 1, 1_000_000);
}

function optionalText(value: unknown, name: string, max: number): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string") throw new PromptError("invalid", `${name} must be a text`).withFields(fieldError(name, "invalid"));
    return value.trim() === "" ? null : value.trim().slice(0, max);
}

/** POST /prompts { key, description? } */
export function readPromptBody(req: Request): { key: string; description: string | null } {
    const values = body(req);
    return { key: checkedPromptKey(values.key), description: optionalText(values.description, "description", 2000) };
}

/** PUT /prompts/:key { description } */
export function readDescriptionBody(req: Request): string | null {
    return optionalText(body(req).description, "description", 2000);
}

/** The schema of a body: an object, or a JSON text of one. */
function schemaOf(value: unknown): unknown {
    if (typeof value !== "string") return value;
    try {
        return JSON.parse(value);
    } catch {
        throw new PromptError("invalid", "output_schema must be a JSON schema (an object, or its JSON text)").withFields(fieldError("output_schema", "invalid"));
    }
}

/**
 * POST /prompts/:key/versions and PUT /prompts/:key/versions/:version: template, model, temperature,
 * output_schema, notes. [partial] (an edit): only the fields the body has.
 */
export function readVersionBody(req: Request, partial: boolean): VersionInput {
    const values = body(req);
    if (!partial && values.template === undefined) {
        throw new PromptError("invalid", "template is required").withFields(fieldError("template", "required"));
    }
    const input: VersionInput = {};
    if (values.template !== undefined) input.template = values.template;
    if (values.model !== undefined) input.model = values.model;
    if (values.temperature !== undefined) input.temperature = values.temperature;
    if (values.output_schema !== undefined) input.outputSchema = values.output_schema === null ? null : schemaOf(values.output_schema);
    if (values.notes !== undefined) input.notes = optionalText(values.notes, "notes", MAX_NOTES_CHARS);
    if (partial && Object.keys(input).length === 0) {
        throw new PromptError("invalid", "Send at least one of template, model, temperature, output_schema or notes").withFields(fieldError("template", "required"));
    }
    return input;
}

/** POST /prompts/:key/versions/:version/publish { activate? } (default true). */
export function readActivateFlag(req: Request): boolean {
    const value = body(req).activate;
    if (value === undefined || value === null) return true;
    if (typeof value !== "boolean") throw new PromptError("invalid", "activate must be true or false").withFields(fieldError("activate", "invalid"));
    return value;
}

/** POST /prompts/:key/activate { version } */
export function readVersionBodyNumber(req: Request): number {
    return wholeNumber(body(req).version, "version", 1, 1_000_000);
}

/** PUT /prompts/:key/experiment { version, percent?, flag? }: a percent of 1 to 100 or a feature flag. */
export function readExperimentBody(req: Request): ExperimentInput {
    const values = body(req);
    const flag = optionalText(values.flag, "flag", 100);
    const percent = values.percent === undefined || values.percent === null ? 0 : wholeNumber(values.percent, "percent", 0, 100);
    if (flag === null && percent === 0) {
        throw new PromptError("invalid", "An A/B test needs percent (1 to 100) or flag (a feature flag of FEATURE_FLAGS)");
    }
    return { version: wholeNumber(values.version, "version", 1, 1_000_000), percent, flag };
}

/** POST /prompts/:key/render { variables?, version? } */
export function readRenderBody(req: Request): { values: Record<string, unknown>; version: number | null } {
    const values = body(req);
    const variables = values.variables ?? {};
    if (variables === null || typeof variables !== "object" || Array.isArray(variables)) {
        throw new PromptError("invalid", "variables must be an object (name: value)").withFields(fieldError("variables", "invalid"));
    }
    return { values: variables, version: values.version === undefined || values.version === null ? null : wholeNumber(values.version, "version", 0, 1_000_000) };
}
