import { Language, SUPPORTED_LANGUAGES } from "tenshi/i18n/Languages";
import { textsFor } from "tenshi/i18n/Texts";
import { tenancyMode } from "tenshi/tenancy/Tenancy";
import type { SystemRoleKey } from "tenshi/rbac/PermissionCatalog";
import type { RoleInfo } from "tenshi/rbac/PermissionService";

/*
    The name and the description of a role, in the language of who reads them.

    Tenshi ships four roles (super admin, admin, client and owner) with their texts in the five languages: tenshi/data/json/i18n/
    roles.<language>.json. The column roles.texts_key says which of those texts a role shows ("admin", "owner"...):

      - with a key, the role reads in the language of the request, and a better text of a new version arrives by itself. A company's copy of
        a template starts with the key of the template;
      - null: somebody wrote the name or the description of the role (or made it), and it comes exactly as they wrote it in every language.
*/

const say = textsFor("roles");

/** What people read of a role. */
export interface RoleText {
    name: string;
    description: string | null;
}

/** A role as its texts need it. */
type RoleWithTexts = Pick<RoleInfo, "name" | "description" | "textsKey">;

/**
 * The texts that read differently where there are companies: the admin manages a company (not the application), and the role of the accounts
 * that register is a member of it (in a SaaS of accounts alone, a client).
 */
const IN_COMPANIES: Partial<Record<SystemRoleKey, ReadonlyArray<keyof RoleText>>> = { admin: ["description"], client: ["name", "description"] };

/** The texts Tenshi ships for the role [key] in [language], as they read in a SaaS of accounts alone (single) or with companies (multi). */
export function factoryRoleText(key: SystemRoleKey, language: Language, mode: "single" | "multi" = tenancyMode()): RoleText {
    const text = (field: keyof RoleText) =>
        say(language, mode === "multi" && IN_COMPANIES[key]?.includes(field) ? `${key}.organization.${field}` : `${key}.${field}`);
    return { name: text("name"), description: text("description") };
}

/** The name and the description of [role] for a person who reads [language]. */
export function roleTextIn(role: RoleWithTexts, language: Language): RoleText {
    return role.textsKey ? factoryRoleText(role.textsKey, language) : { name: role.name, description: role.description };
}

/** The name of [role] for a person who reads [language]; null when the role no longer exists. */
export function roleNameIn(role: RoleWithTexts | null, language: Language): string | null {
    return role === null ? null : roleTextIn(role, language).name;
}

/**
 * What an edit of the name or the description leaves in the row of [role]: [changes] for the audit and [columns] to save (both empty when
 * nothing changes). A form sends back the text it showed, so a text of Tenshi in any language is not a change. Once the person writes one of
 * the two, the role is theirs: the other one stays as they read it, in [language].
 */
export function roleTextChange(role: RoleWithTexts, input: { name?: string; description?: string | null }, language: Language): {
    changes: Record<string, { from: unknown; to: unknown }>;
    columns: { name?: string; description?: string | null; texts_key?: null };
} {
    const key = role.textsKey ?? null;
    const shown: RoleText[] = key === null ? [role] : SUPPORTED_LANGUAGES.map(code => factoryRoleText(key, code));
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    const written: Partial<RoleText> = {};
    for (const field of ["name", "description"] as const) {
        const value = input[field];
        if (value === undefined || shown.some(text => text[field] === value)) continue;
        changes[field] = { from: role[field], to: value };
        Object.assign(written, { [field]: value });
    }
    const nothing = Object.keys(changes).length === 0;
    return { changes, columns: nothing || key === null ? written : { ...roleTextIn(role, language), ...written, texts_key: null } };
}
