import { ModulePermission, PERMISSION_KEY, PermissionArea, PermissionTexts } from "tenshi/modules/defineModule";
import type { PermissionScope } from "tenshi/entity/RolePermission";
import { activeLanguages } from "tenshi/i18n/ActiveLanguages";
import { hasText, translate } from "tenshi/i18n/Texts";

/*
    The names of the permissions and the levels of the roles (RBAC).

    A permission is a key "module.action":
      - the routes built with isValidateRole("PAYMENT") check "payment.<function>" ("payment.update"),
        the names of the module + function_list of Tenshi 1.x, so everything that worked keeps working;
      - requirePermission("role.manage") checks a key of its own;
      - the keys "ui.*" are screens and menus of the front end (GET /me/permissions lists them; the
        login answers them as "screens_access").

    Levels: nobody manages a role or a user of their level or higher (except the super admin).
*/

export type { PermissionScope, PermissionArea };

/** The keys of the system roles (roles.system_key). "owner": the owner of an organization (multi-tenant, A2b). */
export type SystemRoleKey = "super_admin" | "admin" | "client" | "owner";

/** The levels of the roles. A role made by an administrator goes from MIN to MAX_CUSTOM. */
export const ROLE_LEVELS = Object.freeze({
    SUPER_ADMIN: 100,
    ADMIN: 80,
    /** The owner of an organization (multi-tenant): below the admin, so an owner never gives admin */
    ORGANIZATION_OWNER: 70,
    /** The admin in multi-tenant mode: the administrator of an organization, below its owner so an owner can give the role */
    ORGANIZATION_ADMIN: 60,
    CLIENT: 10,
    MIN: 1,
    MAX_CUSTOM: 99,
});

/** One permission of the catalog. */
export interface CatalogEntry {
    key: string;
    /** The module that declares it ("payments") */
    module: string;
    description: string | null;
    /** It can be given with the scope "own" (only the rows of the user) */
    scoped: boolean;
    /** The system roles that get it when it is first seeded */
    grantTo: Array<"admin" | "client" | "owner">;
    /** The system roles that get it only for their own rows (scope "own") when it is first seeded */
    grantOwn?: Array<"admin" | "client" | "owner">;
    /** With companies, the members of one get it for its rows when it is first seeded (see ModulePermission.grantMembers) */
    grantMembers?: boolean;
    /** Where it reaches: the admin of an organization (multi-tenant) only holds the ones of the "organization" scope */
    scope: PermissionArea;
    /** The name and description for people, by language (null: the screen shows the key and the description) */
    texts?: PermissionTexts | null;
}

/**
 * The scope of a declared permission: what it says, else "organization" when its module declares tenantEntities
 * (its rows already belong to one organization), else "platform" (secure by default: a permission that opens
 * data of every organization is never given to the admin of one).
 */
export function permissionAreaOf(permission: { scope?: PermissionArea; tenant?: boolean }): PermissionArea {
    if (permission.scope === "platform" || permission.scope === "organization") return permission.scope;
    return permission.tenant === true ? "organization" : "platform";
}

/** The permission of a route built with isValidateRole(module) for a function: ("PAYMENT", "UPDATE") -> "payment.update". */
export function legacyPermissionKey(module: string, action: string): string {
    return `${String(module ?? "")}.${String(action ?? "")}`.trim().toLowerCase();
}

/** Whether [key] is a screen or a menu of the front end. */
export function isUiKey(key: string): boolean {
    return key.startsWith("ui.");
}

/** The name of the screen of a "ui.*" key, as the login answered in 1.x ("ui.products" -> "PRODUCTS"). */
export function screenNameOf(key: string): string {
    return key.slice(3).toUpperCase();
}

/** Whether [key] is written as a permission key. */
export function isPermissionKey(key: unknown): key is string {
    return typeof key === "string" && PERMISSION_KEY.test(key);
}

/**
 * The texts for people of the permissions that have them (key -> texts): what the module declares, else the files of Tenshi
 * (tenshi/data/json/i18n/permissions.<language>.json, the keys "<permission>.name" and "<permission>.description").
 */
export function permissionTextsByKey(declared: ReadonlyArray<ModulePermission & { declaredBy: string; tenant?: boolean }>): Map<string, PermissionTexts> {
    const texts = new Map<string, PermissionTexts>();
    for (const entry of permissionCatalog(declared)) {
        const found = entry.texts ?? fileTextsOf(entry.key);
        if (found) texts.set(entry.key, found);
    }
    return texts;
}

/** The texts of a permission of Tenshi in every active language, or null when the files do not have it. */
function fileTextsOf(key: string): PermissionTexts | null {
    if (!hasText("permissions", `${key}.name`)) return null;
    const texts: PermissionTexts = {};
    for (const language of activeLanguages()) {
        texts[language] = { name: translate(language, "permissions", `${key}.name`), description: translate(language, "permissions", `${key}.description`) };
    }
    return texts;
}

/**
 * The catalog: what the modules declare (defineModule). A key declared twice keeps the first
 * declaration. Sorted by key.
 */
export function permissionCatalog(declared: ReadonlyArray<ModulePermission & { declaredBy: string; tenant?: boolean }>): CatalogEntry[] {
    const entries = new Map<string, CatalogEntry>();
    const add = (entry: CatalogEntry) => {
        if (isPermissionKey(entry.key) && !entries.has(entry.key)) entries.set(entry.key, entry);
    };

    for (const permission of declared) {
        const grantTo = permission.grantTo ? [...permission.grantTo] : ["admin" as const];
        const own = (permission.grantOwn ?? []).length > 0 ? { grantOwn: [...permission.grantOwn!] } : {};
        const members = permission.grantMembers === true ? { grantMembers: true } : {};
        const scope = permissionAreaOf(permission);
        if (typeof permission.key === "string") {
            add({ key: permission.key, module: permission.declaredBy, description: permission.description ?? null,
                  scoped: permission.scoped === true, grantTo, ...own, ...members, scope, texts: permission.texts ?? null });
            continue;
        }
        for (const action of permission.actions ?? []) {
            add({
                key: legacyPermissionKey(permission.module ?? "", action),
                module: permission.declaredBy,
                description: permission.description ? `${permission.description} (${action.toLowerCase()})` : null,
                scoped: permission.scoped !== false,
                grantTo,
                ...own,
                ...members,
                scope,
                texts: permission.texts ?? null,
            });
        }
    }
    return [...entries.values()].sort((a, b) => a.key.localeCompare(b.key));
}
