import { PermissionGrant } from "@TenshiJS/rbac/RoleGuard";
import { RoleInput, parsePermissionGrants, parseRoleInput } from "@TenshiJS/builtin/role/validations/RoleValidations";
import { OrganizationRuleError } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";
import { invalidFactory } from "@TenshiJS/errors/FieldErrors";
import { Request } from "express";

/*
    The bodies and the query of the routes of the roles of a company (/organization_role). A mistake is an
    OrganizationRuleError("invalid") with the stable codes in data.errors; the text is English, for developers.

    A company's role has a level from 11 to 59 (an own role); a copy of a template keeps the level of the template.
*/

/** The levels a company's own role may have: above the member (10), below the admin (60). */
export const COMPANY_ROLE_LEVELS = Object.freeze({ min: 11, max: 59 });

/** The most roles of its own one company may have (a copy of a template does not count). */
export const COMPANY_ROLES_MAX = 50;

const invalid = invalidFactory(message => new OrganizationRuleError("invalid", message));

/** The ?code= of a route: the code of a role. */
export function roleCodeOf(req: Request): string {
    const code = req.query?.code;
    if (typeof code !== "string" || code.trim() === "") throw invalid("code", "required", "Send the code of the role in the URL: ?code=");
    if (!/^[A-Za-z0-9_.:-]{1,100}$/.test(code.trim())) throw invalid("code", "format", "code is up to 100 letters, digits or _ . : -");
    return code.trim();
}

export interface CompanyRoleBody {
    input: RoleInput;
    /** null: the body did not send permissions (keep them) */
    grants: PermissionGrant[] | null;
}

/** The body of POST /organization_role/add: code, name and level (11 to 59) are required; description and permissions are not. */
export function parseNewCompanyRole(body: unknown): CompanyRoleBody {
    const source = body as any;
    const input = parseRoleInput(body, true, COMPANY_ROLE_LEVELS);
    const grants = source?.permissions === undefined ? [] : parsePermissionGrants(body);
    return { input: { code: input.code, name: input.name, description: input.description, level: input.level }, grants };
}

/** The body of PUT /organization_role/edit?code=: at least one of name, description, level (own roles) or permissions. */
export function parseCompanyRoleChange(body: unknown): CompanyRoleBody {
    if (body === null || typeof body !== "object" || Array.isArray(body)) throw invalid("body", "invalid", "Send a JSON object");
    const source = body as any;
    const grants = source.permissions === undefined ? null : parsePermissionGrants(body);
    const hasOther = ["name", "description", "level"].some(field => source[field] !== undefined);
    if (!hasOther && grants === null) throw invalid("body", "required", "Send at least one of name, description, level or permissions");
    const input = hasOther ? parseRoleInput({ name: source.name, description: source.description, level: source.level }, false, COMPANY_ROLE_LEVELS) : {};
    return { input: { name: input.name, description: input.description, level: input.level }, grants };
}
