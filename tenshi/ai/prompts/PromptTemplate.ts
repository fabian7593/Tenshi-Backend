import type { FieldError } from "@TenshiJS/errors/FieldErrors";
/*
    The templates of the registry of prompts. A template is a text with variables:

        You answer the customers of {{{company}}}.
        The customer wrote:
        <customer_message>
        {{message}}
        </customer_message>

      {{name}}    a value that may come from a user: it is ESCAPED (see escapeUntrusted), so it can never
                  close the tag around it nor pass for an instruction of the system;
      {{{name}}}  a value the code trusts (a name of the configuration, a text of the application): as it is.

    render() checks that every variable of the template has a value (a missing one is an error that
    names it, never an empty hole in the prompt) and fills them in one pass: a value that looks like a
    variable ("{{x}}") stays a text. Values the template does not use are ignored, so a new version
    that drops a variable never breaks the code that still sends it.
*/

/** A variable of a template: its name and whether it is written raw ({{{name}}}). */
export interface TemplateVariable {
    name: string;
    raw: boolean;
}

/** The values of a render: texts, numbers or booleans (anything else is written as JSON). */
export type PromptValues = Record<string, unknown>;

/** Why a prompt could not be used. The admin routes map the code to an HTTP status. */
export type PromptErrorCode = "not_found" | "missing_variables" | "invalid" | "conflict" | "integrity";

export class PromptError extends Error {
    /** The stable codes of a validation error (data.errors); the message is English, for developers */
    fieldErrors: FieldError[] = [];

    constructor(readonly code: PromptErrorCode, message: string, readonly details: string[] = []) {
        super(message);
        this.name = "PromptError";
    }

    /** Adds the stable code of a field; returns the same error so it can be thrown. */
    withFields(...errors: FieldError[]): this {
        this.fieldErrors = [...this.fieldErrors, ...errors];
        return this;
    }
}

/** {{{name}}} or {{name}}: the triple braces first, so "{{{a}}}" is never read as "{{" + "{a}}}". */
const VARIABLE = /\{\{\{\s*([A-Za-z_][A-Za-z0-9_]{0,63})\s*\}\}\}|\{\{\s*([A-Za-z_][A-Za-z0-9_]{0,63})\s*\}\}/g;

/** The variables of [template], in order of first use. A name written both ways is an error. */
export function templateVariables(template: string): TemplateVariable[] {
    const found = new Map<string, boolean>();
    for (const match of String(template ?? "").matchAll(VARIABLE)) {
        const raw = match[1] !== undefined;
        const name = match[1] ?? match[2];
        if (found.has(name) && found.get(name) !== raw) {
            throw new PromptError("invalid", `The variable "${name}" is written as {{${name}}} and as {{{${name}}}}: use one of them`);
        }
        found.set(name, raw);
    }
    return [...found.entries()].map(([name, raw]) => ({ name, raw }));
}

/** Characters a user cannot see that change how a text reads: zero-width, bidi overrides, the BOM. */
const INVISIBLE = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;
/** Control characters except tab and new line. */
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
/** The role and turn markers of chat models (<|im_start|>, [INST], <<SYS>>...): a user never writes them. */
const ROLE_MARKERS = /<\|[^|<>\n]{0,40}\|>|\[\/?INST\]|<<\/?SYS>>/gi;

/**
 * A text that came from a user, made safe to put inside a prompt: without invisible and control
 * characters, without the role markers of chat models, and with < and > written as &lt; and &gt;
 * (it can never close the tag that holds it, nor open one that looks like the system's).
 */
export function escapeUntrusted(text: string): string {
    return String(text ?? "")
        .replace(/\r\n?/g, "\n")
        .replace(INVISIBLE, "")
        .replace(CONTROL, "")
        .replace(ROLE_MARKERS, "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

/** A value as the text of the prompt (null and undefined are "missing"). */
function textOf(value: unknown): string {
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
    return JSON.stringify(value);
}

/**
 * [template] with its variables filled from [values]. Throws PromptError "missing_variables" (with the
 * names) when one has no value. {{name}} values are escaped; {{{name}}} values go as they are.
 */
export function renderTemplate(template: string, values: PromptValues = {}): string {
    const variables = templateVariables(template);
    const missing = variables.filter(variable => values[variable.name] === undefined || values[variable.name] === null).map(variable => variable.name);
    if (missing.length > 0) {
        throw new PromptError("missing_variables", `The prompt needs a value for: ${missing.join(", ")}`, missing);
    }
    return String(template).replace(VARIABLE, (_whole, rawName: string | undefined, escapedName: string | undefined) =>
        rawName !== undefined ? textOf(values[rawName]) : escapeUntrusted(textOf(values[escapedName!])));
}
