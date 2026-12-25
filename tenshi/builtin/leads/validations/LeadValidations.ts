import { FieldError, fieldError } from "@TenshiJS/errors/FieldErrors";
import { ConstRegex } from "@TenshiJS/consts/Const";
import { getRegex } from "@TenshiJS/utils/jsonUtils";
import { toRegExp } from "@TenshiJS/objects/RegexObject";
import { isSupportedLanguage } from "@TenshiJS/i18n/Languages";
import { LEAD_KIND, LEAD_STATUS, Lead } from "@TenshiJS/entity/Lead";

/** How long each text of the form may be. */
export const LEAD_TEXTS = { name: 120, company: 120, message: 2000, notes: 4000 } as const;
const EMAIL_MAX = 254;

export type LeadInput = Pick<Lead, "kind" | "email" | "name" | "company" | "message" | "language">;
export type LeadChange = Partial<Pick<Lead, "status" | "notes">>;

/** An optional text: null when it is empty; the problem is added to [errors] when it is not a text or it is too long. */
function textOf(body: any, field: keyof typeof LEAD_TEXTS, errors: FieldError[]): string | null {
    const value = body[field];
    if (value === undefined || value === null) return null;
    if (typeof value !== "string") {
        errors.push(fieldError(field, "invalid"));
        return null;
    }
    const text = value.trim();
    if (text.length > LEAD_TEXTS[field]) errors.push(fieldError(field, "too_long", { max: LEAD_TEXTS[field] }));
    return text === "" ? null : text;
}

/** The form of the landing page (POST /leads), or every field that is wrong. */
export function readLead(body: any): { input: LeadInput; errors: FieldError[] } {
    const source = body !== null && typeof body === "object" ? body : {};
    const errors: FieldError[] = [];
    const email = typeof source.email === "string" ? source.email.trim().toLowerCase() : "";
    if (email === "") errors.push(fieldError("email", "required"));
    else if (email.length > EMAIL_MAX || !toRegExp(getRegex(ConstRegex.EMAIL_REGEX)).test(email)) errors.push(fieldError("email", "format"));
    if (!LEAD_KIND.includes(source.kind)) errors.push(fieldError("kind", "invalid", { allowed: LEAD_KIND.join(", ") }));
    const input: LeadInput = {
        kind: source.kind, email, name: textOf(source, "name", errors), company: textOf(source, "company", errors), message: textOf(source, "message", errors),
        language: isSupportedLanguage(source.language) ? source.language : null,
    };
    return { input, errors };
}

/** What the team changes of a contact (PUT /leads/edit): where it is and its notes, never what the person wrote. */
export function readLeadChange(body: any): { change: LeadChange; errors: FieldError[] } {
    const source = body !== null && typeof body === "object" ? body : {};
    const errors: FieldError[] = [];
    const change: LeadChange = {};
    if (source.status !== undefined) {
        if (LEAD_STATUS.includes(source.status)) change.status = source.status;
        else errors.push(fieldError("status", "invalid", { allowed: LEAD_STATUS.join(", ") }));
    }
    if (source.notes !== undefined) change.notes = textOf(source, "notes", errors);
    return { change, errors };
}
