import { RoleRuleError, PermissionGrant } from "@TenshiJS/rbac/RoleGuard";
import { ROLE_LEVELS, isPermissionKey } from "@TenshiJS/rbac/PermissionCatalog";

/*
    The bodies of the role routes (POST /roles, PUT /roles/:code, PUT /roles/:code/permissions,
    PUT /users/:id/role). A mistake throws RoleRuleError("invalid") with a message that says what to
    fix (the route answers 400).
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
}

const invalid = (message: string) => new RoleRuleError("invalid", message);

function optionalBoolean(body: any, field: string): boolean | undefined {
    if (body[field] === undefined) return undefined;
    if (typeof body[field] !== "boolean") throw invalid(`${field} must be true or false`);
    return body[field];
}

/** The fields of a new role (creating = code, name and level are required) or of a change. */
export function parseRoleInput(body: unknown, creating: boolean): RoleInput {
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
        throw invalid("Send a JSON object");
    }
    const source = body as any;
    const input: RoleInput = {};

    if (creating) {
        if (typeof source.code !== "string" || !ROLE_CODE.test(source.code.trim())) {
            throw invalid("code is required: up to 100 letters, digits or _ . : -");
        }
        input.code = source.code.trim();
    }
    if (source.name !== undefined || creating) {
        if (typeof source.name !== "string" || source.name.trim() === "" || source.name.trim().length > 150) {
            throw invalid("name is required (1 to 150 characters)");
        }
        input.name = source.name.trim();
    }
    if (source.description !== undefined) {
        if (source.description !== null && (typeof source.description !== "string" || source.description.length > 500)) {
            throw invalid("description must be a text of up to 500 characters, or null");
        }
        input.description = source.description === null || source.description.trim() === "" ? null : source.description.trim();
    }
    if (source.level !== undefined || creating) {
        if (!Number.isInteger(source.level) || source.level < ROLE_LEVELS.MIN || source.level > ROLE_LEVELS.MAX_CUSTOM) {
            throw invalid(`level is required: a whole number from ${ROLE_LEVELS.MIN} to ${ROLE_LEVELS.MAX_CUSTOM} (100 is the super admin)`);
        }
        input.level = source.level;
    }
    input.is_public = optionalBoolean(source, "is_public");
    input.is_default = optionalBoolean(source, "is_default");
    input.is_org_assignable = optionalBoolean(source, "is_org_assignable");
    if (!creating && Object.values(input).every(value => value === undefined)) {
        throw invalid("Send at least one of name, description, level, is_public, is_default or is_org_assignable");
    }
    return input;
}

/**
 * The body of PUT /roles/:code/permissions: { "permissions": ["document.get_all", { "key": "document.update", "scope": "own" }] }
 * (a text is the scope "all"). The list replaces the permissions of the role.
 */
export function parsePermissionGrants(body: unknown): PermissionGrant[] {
    const list = (body as any)?.permissions;
    if (!Array.isArray(list) || list.length > 500) {
        throw invalid("permissions must be a list (up to 500) of keys, or of { key, scope } with scope own or all");
    }
    const grants = new Map<string, PermissionGrant>();
    for (const item of list) {
        const key = typeof item === "string" ? item : item?.key;
        const scope = typeof item === "string" || item?.scope === undefined ? "all" : item.scope;
        if (!isPermissionKey(key) || (scope !== "own" && scope !== "all")) {
            throw invalid("every permission is a key such as \"document.update\", or { key, scope } with scope own or all");
        }
        grants.set(key, { key, scope });
    }
    return [...grants.values()];
}

/** The body of PUT /users/:id/role: { "role_code": "..." }. */
export function parseRoleAssignment(body: unknown): string {
    const code = (body as any)?.role_code;
    if (typeof code !== "string" || !ROLE_CODE.test(code.trim())) {
        throw invalid("role_code is required (the code of a role of GET /roles)");
    }
    return code.trim();
}
