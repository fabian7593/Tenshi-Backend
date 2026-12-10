import { namedSchema } from "tenshi/openapi/NamedSchemas";
import { SUPPORTED_LANGUAGES } from "tenshi/i18n/Languages";
import type { JsonSchema } from "tenshi/openapi/RouteRegistry";
import type { TranslatedField } from "tenshi/i18n/Translations";

/*
    The contract of `translations` (tenshi/i18n/Translations.ts): the same shape in the plans, the packs of credits and the prices of
    the actions. Only the admin routes have it; what a person reads already comes in its language, with the same names of fields.
*/

/** The description of a text that follows the language of the request. */
export const IN_LANGUAGE = "In the language of Accept-Language; the original text when it has no version in that language";

/** The description of a text of a role (tenshi/rbac/RoleTexts.ts). */
export const ROLE_IN_LANGUAGE = "In the language of Accept-Language for the roles Tenshi ships; as it was written when a person named the role";

/** What the admin routes answer: the texts of each language ({} without any). */
export const TRANSLATIONS = namedSchema("Translations", {
    type: "object",
    description: `The versions of the texts in other languages (${SUPPORTED_LANGUAGES.join(", ")}; only the ones that are on). A text that is missing uses the original. {} when nothing is translated`,
    additionalProperties: { type: "object", properties: { name: { type: "string" }, description: { type: "string" } } },
});

/** The field translations of a body: [limits] says which texts the row has and how long each one may be. */
export function translationsBody(limits: Partial<Record<TranslatedField, number>>): JsonSchema {
    const properties = Object.fromEntries(Object.entries(limits).map(([field, maxLength]) => [field, { type: ["string", "null"], maxLength }]));
    return {
        type: ["object", "null"],
        additionalProperties: { type: ["object", "null"], properties, additionalProperties: false },
        description: "language -> its texts, for example { \"es\": { \"name\": \"Equipo\" } }. Only what is sent changes: an empty text (or null) removes that translation, " +
            "null in a language removes the language and null for everything removes them all. Only the languages that are on (GET /app/capabilities); anything else answers 400 with data.errors (translations.es.name)",
    };
}
