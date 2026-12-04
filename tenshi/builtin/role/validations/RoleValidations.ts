import { RoleRuleError, PermissionGrant } from "@TenshiJS/rbac/RoleGuard";
import { ROLE_LEVELS, isPermissionKey } from "@TenshiJS/rbac/PermissionCatalog";
import { invalidFactory } from "@TenshiJS/errors/FieldErrors";

/*
    The bodies of the role routes (POST /roles, PUT /roles/:code, PUT /roles/:code/permissions,
    PUT /users/:id/role). A mistake throws RoleRuleError("invalid") with an English message for developers and
    the stable codes in data.errors (the route answers 400).
*/

/** The code of a role: letters, digits and _ . : - (it is the value of users.role_code). */
export const ROLE_CODE = /^[A-Za-z0-9_.:-]{1,100}$/;

/** What a role body may set. */
export interface RoleInput {
    code?: string;
    name?: string;
    description?: string | null;
    level?: number;
    is_public?: boolean;
    is_default?: boolean;
    /** The organizations may give it (only the super admin sets it) */
    is_org_assignable?: boolean;
    /** The organizations may change it (a copy for that organization): only the super admin sets it */
    org_editable?: boolean;
}

const invalid = invalidFactory(message => new RoleRuleError("invalid", message));

function optionalBoolean(body: any, field: string): boolean | undefined {
    if (body[field] === undefined) return undefined;
    if (typeof body[field] !== "boolean") throw invalid(field, "invalid", `${field} must be true or false`);
    return body[field];
}

/** The fields of a new role (creating = code, name and level are required) or of a change. */
export function parseRoleInput(body: unknown, creating: boolean, levelRange: { min: number; max: number } = { min: ROLE_LEVELS.MIN, max: ROLE_LEVELS.MAX_CUSTOM }): RoleInput {
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
        throw invalid("body", "invalid", "Send a JSON object");
    }
    const source = body as any;
    const input: RoleInput = {};

    if (creating) {
        if (typeof source.code !== "string" || source.code.trim() === "") throw invalid("code", "required", "code is required: up to 100 letters, digits or _ . : -");
        if (!ROLE_CODE.test(source.code.trim())) throw invalid("code", source.code.trim().length > 100 ? "too_long" : "format", "code is required: up to 100 letters, digits or _ . : -", source.code.trim().length > 100 ? { max: 100 } : undefined);
        input.code = source.code.trim();
    }
    if (source.name !== undefined || creating) {
        if (typeof source.name !== "string" || source.name.trim() === "") throw invalid("name", "required", "name is required (1 to 150 characters)");
        if (source.name.trim().length > 150) throw invalid("name", "too_long", "name is required (1 to 150 characters)", { max: 150 });
        input.name = source.name.trim();
    }
    if (source.description !== undefined) {
        if (source.description !== null && typeof source.description !== "string") throw invalid("description", "invalid", "description must be a text of up to 500 characters, or null");
        if (typeof source.description === "string" && source.description.length > 500) throw invalid("description", "too_long", "description must be a text of up to 500 characters, or null", { max: 500 });
        input.description = source.description === null || source.description.trim() === "" ? null : source.description.trim();
    }
    if (source.level !== undefined || creating) {
        if (source.level === undefined || source.level === null) throw invalid("level", "required", `level is required: a whole number from ${levelRange.min} to ${levelRange.max}`);
        if (!Number.isInteger(source.level) || source.level < levelRange.min || source.level > levelRange.max) {
            throw invalid("level", "out_of_range", `level is required: a whole number from ${levelRange.min} to ${levelRange.max} (100 is the super admin)`, { min: levelRange.min, max: levelRange.max });
        }
        input.level = source.level;
    }
    input.is_public = optionalBoolean(source, "is_public");
    input.is_default = optionalBoolean(source, "is_default");
    input.is_org_assignable = optionalBoolean(source, "is_org_assignable");
    input.org_editable = optionalBoolean(source, "org_editable");
    if (!creating && Object.values(input).every(value => value === undefined)) {
        throw invalid("body", "required", "Send at least one of name, description, level, is_public, is_default, is_org_assignable or org_editable");
    }
    return input;
}

/**
 * The body of PUT /roles/:code/permissions: { "permissions": ["document.get_all", { "key": "document.update", "scope": "own" }] }
 * (a text is the scope "all"). The list replaces the permissions of the role.
 */
export function parsePermissionGrants(body: unknown): PermissionGrant[] {
    const list = (body as any)?.permissions;
    if (list === undefined) throw invalid("permissions", "required", "permissions must be a list (up to 500) of keys, or of { key, scope } with scope own or all");
    if (!Array.isArray(list)) throw invalid("permissions", "invalid", "permissions must be a list (up to 500) of keys, or of { key, scope } with scope own or all");
    if (list.length > 500) throw invalid("permissions", "too_long", "permissions must be a list (up to 500) of keys, or of { key, scope } with scope own or all", { max: 500 });
    const grants = new Map<string, PermissionGrant>();
    for (const item of list) {
        const key = typeof item === "string" ? item : item?.key;
        const scope = typeof item === "string" || item?.scope === undefined ? "all" : item.scope;
        if (!isPermissionKey(key) || (scope !== "own" && scope !== "all")) {
            throw invalid("permissions", "invalid", "every permission is a key such as \"document.update\", or { key, scope } with scope own or all");
        }
        grants.set(key, { key, scope });
    }
    return [...grants.values()];
}

/** The body of PUT /users/:id/role: { "role_code": "..." }. */
export function parseRoleAssignment(body: unknown): string {
    const code = (body as any)?.role_code;
    if (code === undefined || code === null || (typeof code === "string" && code.trim() === "")) {
        throw invalid("role_code", "required", "role_code is required (the code of a role of GET /roles)");
    }
    if (typeof code !== "string" || !ROLE_CODE.test(code.trim())) {
        throw invalid("role_code", "format", "role_code is required (the code of a role of GET /roles)");
    }
    return code.trim();
}
