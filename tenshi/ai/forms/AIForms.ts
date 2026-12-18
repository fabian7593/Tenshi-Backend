import type { JsonSchema } from "tenshi/ai/json/JsonSchema";
import { activeLanguages } from "tenshi/i18n/ActiveLanguages";

/*
    3.1.12, "Complete with AI": the forms the AI may fill, registered in the server (never read from the screen).

    Each form says its fields (with their type and limits), the permission a person needs to use it, the prompt of the
    registry that fills it (with its version, so its votes and A/B tests work like the ones of the chat) and the module
    it belongs to. From them the code builds the JSON schema the answer must follow: the model cannot invent a field nor
    write one it should not, and every answer is checked by the code (AIClient.structured).

    A field marked "translatable" asks one value per active language (PREFERENCES.LANGUAGES), like the texts of a
    notification in the 5 languages. The answer is only a proposal: the screen marks what the AI suggested and the
    person accepts or discards it field by field, then saves with the usual route of the form.

    A module registers its forms when it loads:

        registerAIForm({
            key: "notification.template", module: "notification", permission: "notification.create",
            description: "A notification sent to the users: its subject, the texts of the email and of the app",
            fields: [{ name: "subject", type: "text", maxLength: 100, translatable: true, description: "..." }, ...],
        });
*/

/** The kinds of field a form can ask the AI for. */
export const AI_FORM_FIELD_TYPES = ["text", "long_text", "number", "integer", "boolean", "date", "choice", "list"] as const;
export type AIFormFieldType = typeof AI_FORM_FIELD_TYPES[number];

export interface AIFormField {
    /** The name of the field in the body of the form (letters, digits and _) */
    name: string;
    type: AIFormFieldType;
    /** What goes in it, for the model (in English: it is part of the prompt) */
    description: string;
    /** A text: its maximum length (default 200 for "text", 2000 for "long_text") */
    maxLength?: number;
    /** A number: its limits */
    minimum?: number;
    maximum?: number;
    /** A "choice": its values */
    options?: string[];
    /** A "list" of texts: at most this many (default 10) */
    maxItems?: number;
    /** One value per active language */
    translatable?: boolean;
}

export interface AIFormDefinition {
    /** A unique key: "<module>.<name>" (lowercase letters, digits, _ and .) */
    key: string;
    /** The module it belongs to: the form is offered only while the module is on */
    module: string;
    /** The permission a person needs to fill it with AI (the same one of the route that saves it) */
    permission: string;
    /** What the form is, for the model and for the list of forms (in English) */
    description: string;
    fields: AIFormField[];
    /** 3.2.3: a form of a screen of the platform (a notice for every user): the platform pays it, whatever the plan of who fills it */
    platform?: boolean;
    /** The prompt of the registry that fills it (default "ai.form.complete") */
    prompt?: string;
}

/** The prompt that fills every form that does not bring its own (tenshi/ai/prompts/seeds/ai.form.complete.md). */
export const FORM_COMPLETE_PROMPT = "ai.form.complete";

const KEY_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
const FIELD_PATTERN = /^[a-z][a-z0-9_]{0,59}$/;
const DEFAULT_MAX_LENGTH: Record<string, number> = { text: 200, long_text: 2000 };

const registry = new Map<string, AIFormDefinition>();

/** The problems of [form] (an empty list = it can be registered). */
export function aiFormProblems(form: AIFormDefinition): string[] {
    const problems: string[] = [];
    if (!KEY_PATTERN.test(form.key ?? "")) problems.push(`the key "${form.key}" must be "<module>.<name>" in lowercase`);
    if (!form.module) problems.push("it needs its module");
    if (!form.permission) problems.push("it needs the permission of the route that saves it");
    if (!form.description?.trim()) problems.push("it needs a description");
    if (!Array.isArray(form.fields) || form.fields.length === 0) problems.push("it needs at least one field");
    const seen = new Set<string>();
    for (const field of form.fields ?? []) {
        if (!FIELD_PATTERN.test(field.name ?? "")) problems.push(`the field "${field.name}" must be lowercase letters, digits and _`);
        if (seen.has(field.name)) problems.push(`the field "${field.name}" is repeated`);
        seen.add(field.name);
        if (!AI_FORM_FIELD_TYPES.includes(field.type)) problems.push(`the field "${field.name}" has an unknown type "${field.type}"`);
        if (!field.description?.trim()) problems.push(`the field "${field.name}" needs a description`);
        if (field.type === "choice" && (!Array.isArray(field.options) || field.options.length === 0)) {
            problems.push(`the field "${field.name}" is a choice without options`);
        }
    }
    return problems;
}

/** Registers [form] (the same key again replaces it: a project can change a form of Tenshi). */
export function registerAIForm(form: AIFormDefinition): void {
    const problems = aiFormProblems(form);
    if (problems.length > 0) {
        throw new Error(`The AI form "${form.key}" is not valid: ${problems.join("; ")}`);
    }
    registry.set(form.key, form);
}

/** Every registered form, by key. */
export function aiForms(): AIFormDefinition[] {
    return [...registry.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/** The form of [key], or null. */
export function aiForm(key: string): AIFormDefinition | null {
    return registry.get(key) ?? null;
}

/** Only for the tests: forgets the forms registered by them. */
export function unregisterAIFormForTests(key: string): void {
    registry.delete(key);
}

/** The JSON schema of the value of one field (null = the AI has nothing for it). */
function valueSchema(field: AIFormField): JsonSchema {
    switch (field.type) {
        case "text":
        case "long_text":
            return { type: ["string", "null"], maxLength: field.maxLength ?? DEFAULT_MAX_LENGTH[field.type] };
        case "number":
        case "integer":
            return { type: [field.type, "null"], ...(field.minimum !== undefined ? { minimum: field.minimum } : {}),
                     ...(field.maximum !== undefined ? { maximum: field.maximum } : {}) };
        case "boolean":
            return { type: ["boolean", "null"] };
        case "date":
            return { type: ["string", "null"], pattern: "^\\d{4}-\\d{2}-\\d{2}$" };
        case "choice":
            return { type: ["string", "null"], enum: [...(field.options ?? []), null] };
        case "list":
            return { type: ["array", "null"], items: { type: "string", maxLength: field.maxLength ?? DEFAULT_MAX_LENGTH.text }, maxItems: field.maxItems ?? 10 };
    }
}

/**
 * The schema the answer of the model must follow: one property per field, every one required (null when it has nothing
 * for it) and no other. A translatable field is an object with one value per language of [languages].
 */
export function aiFormSchema(form: AIFormDefinition, languages: string[] = activeLanguages()): JsonSchema {
    const properties: Record<string, JsonSchema> = {};
    for (const field of form.fields) {
        const value = { ...valueSchema(field), description: field.description };
        properties[field.name] = field.translatable
            ? {
                type: "object", description: `${field.description} (one value per language: ${languages.join(", ")})`,
                properties: Object.fromEntries(languages.map(language => [language, valueSchema(field)])),
                required: languages, additionalProperties: false,
            }
            : value;
    }
    return { type: "object", properties, required: form.fields.map(field => field.name), additionalProperties: false };
}

/** The fields of [form] for the model: one line each ("- subject (text, at most 100 characters, one per language): ..."). */
export function describeAIFormFields(form: AIFormDefinition): string {
    return form.fields.map(field => {
        const traits: string[] = [field.type];
        if (field.type === "text" || field.type === "long_text") traits.push(`at most ${field.maxLength ?? DEFAULT_MAX_LENGTH[field.type]} characters`);
        if (field.type === "date") traits.push("YYYY-MM-DD");
        if (field.type === "choice") traits.push(`one of: ${(field.options ?? []).join(", ")}`);
        if (field.minimum !== undefined) traits.push(`minimum ${field.minimum}`);
        if (field.maximum !== undefined) traits.push(`maximum ${field.maximum}`);
        if (field.translatable) traits.push("one value per language");
        return `- ${field.name} (${traits.join(", ")}): ${field.description}`;
    }).join("\n");
}

/**
 * Only the values the form has, of the right type, and of the active languages; what is not (an unknown field, a value of
 * another type) is left out: the values a person already wrote go to the model as context, never as instructions.
 */
export function knownAIFormValues(form: AIFormDefinition, values: Record<string, unknown> | null, languages: string[] = activeLanguages()): Record<string, unknown> {
    const known: Record<string, unknown> = {};
    if (values === null) return known;
    for (const field of form.fields) {
        const value = values[field.name];
        if (value === undefined || value === null || value === "") continue;
        if (field.translatable) {
            if (typeof value !== "object" || Array.isArray(value)) continue;
            const perLanguage = Object.fromEntries(languages
                .map(language => [language, (value as Record<string, unknown>)[language]])
                .filter(([, text]) => typeof text === "string" && text.trim() !== ""));
            if (Object.keys(perLanguage).length > 0) known[field.name] = perLanguage;
        } else if (["string", "number", "boolean"].includes(typeof value) || (field.type === "list" && Array.isArray(value))) {
            known[field.name] = value;
        }
    }
    return known;
}

/** The fields of a proposal that have something (a translatable one, in at least one language). */
export function filledAIFormFields(form: AIFormDefinition, proposal: Record<string, unknown>): string[] {
    return form.fields.filter(field => {
        const value = proposal[field.name];
        if (value === null || value === undefined) return false;
        if (field.translatable) return Object.values(value as Record<string, unknown>).some(text => text !== null && text !== "");
        if (Array.isArray(value)) return value.length > 0;
        return value !== "";
    }).map(field => field.name);
}
