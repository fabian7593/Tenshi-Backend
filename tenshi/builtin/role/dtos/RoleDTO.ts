import { PermissionInfo, RoleInfo } from "@TenshiJS/rbac/PermissionService";
import { PermissionScope, isUiKey } from "@TenshiJS/rbac/PermissionCatalog";
import { roleNameIn, roleTextIn } from "@TenshiJS/rbac/RoleTexts";
import type { PermissionTexts } from "@TenshiJS/modules/defineModule";
import type { Language } from "@TenshiJS/i18n/Languages";
import { activeLanguages } from "@TenshiJS/i18n/ActiveLanguages";

/** A role as the API answers it to a person who reads [language] (with its permissions when [withPermissions]). */
export function roleToResponse(role: RoleInfo, language: Language, withPermissions: boolean = false): any {
    const text = roleTextIn(role, language);
    const answer: any = {
        code: role.code,
        name: text.name,
        description: text.description,
        level: role.level,
        system_key: role.systemKey,
        is_public: role.isPublic,
        is_default: role.isDefault,
        // The organizations may give it (multi-tenant)
        is_org_assignable: role.isOrgAssignable === true,
        // A company may copy and edit it (roles per company)
        org_editable: role.orgEditable === true,
        permission_count: role.permissions.size,
    };
    if (withPermissions) {
        answer.permissions = [...role.permissions.entries()]
            .map(([key, scope]) => ({ key, scope }))
            .sort((a, b) => a.key.localeCompare(b.key));
    }
    return answer;
}

/**
 * A permission of the catalog as the API answers it. [texts] are the name and description for people (permissionTextsByKey;
 * null: the permission has none, the screen shows its key); [language] picks the ones of name and description (the language of
 * the request; a language without text takes the English one), and "texts" has every active language, so a screen with its own
 * language does not depend on the header.
 */
export function permissionToResponse(permission: PermissionInfo, texts: PermissionTexts | null = null, language: Language = "en"): any {
    const textIn = (code: Language) => {
        const text = texts?.[code] ?? texts?.en ?? Object.values(texts ?? {})[0] ?? null;
        return text === null ? null : { name: text.name, description: text.description ?? permission.description };
    };
    return {
        key: permission.key,
        module: permission.module,
        name: textIn(language)?.name ?? null,
        description: textIn(language)?.description ?? permission.description,
        texts: texts === null ? null : Object.fromEntries(activeLanguages().map(code => [code, textIn(code)])),
        scoped: permission.scoped,
        // Where it reaches: "platform" (the whole application) or "organization" (inside the active organization)
        scope: permission.scope ?? "platform",
        is_ui: isUiKey(permission.key),
    };
}

/** GET /me/permissions: the role, every permission with its scope, and the "ui.*" keys apart (for the front end). */
export function myPermissionsToResponse(role: RoleInfo | null, roleCode: string, level: number,
                                        permissions: Array<{ key: string; scope: PermissionScope }>, language: Language): any {
    return {
        // The same role as GET /me/context: name and description in [language] for the roles Tenshi ships
        role: { code: roleCode, name: roleNameIn(role, language), description: role === null ? null : roleTextIn(role, language).description, level,
                system_key: role?.systemKey ?? null },
        permissions: permissions.filter(permission => !isUiKey(permission.key)),
        ui: permissions.filter(permission => isUiKey(permission.key)).map(permission => permission.key),
    };
}
