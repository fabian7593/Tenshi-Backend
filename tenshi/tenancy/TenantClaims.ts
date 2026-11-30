import JWTObject from "tenshi/objects/JWTObject";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { getPermissionService } from "tenshi/rbac/PermissionService";

/*
    The organization in the tokens (multi-tenant).

      claims "role"      the role of the platform (users.role_code), as always;
      claim  "org"       the active organization;
      claim  "org_role"  the role of the user in it (organization_members.role_code).

    A token is only for one organization: changing it (POST /me/organization) starts a new session
    with new tokens. Removing a member, changing its role or closing the organization ends its
    sessions there, so its tokens stop at once in every process (the revocation of).
*/

/** The active organization of a token and the role there, or null. */
export interface OrganizationClaim {
    id: string;
    roleCode: string;
}

/** The organization claims of [source] (a verified token), or null when it has none (or in single mode). */
export function organizationOfToken(source: Partial<JWTObject> | null | undefined): OrganizationClaim | null {
    if (!isMultiTenant() || typeof source?.org !== "string" || source.org === "" ||
        typeof source.org_role !== "string" || source.org_role === "") {
        return null;
    }
    return { id: source.org, roleCode: source.org_role };
}

/** The claims "org" and "org_role" of [organization] (none for null). */
export function organizationClaims(organization: OrganizationClaim | null): Pick<JWTObject, "org" | "org_role"> {
    return organization === null ? {} : { org: organization.id, org_role: organization.roleCode };
}

/**
 * The identity of an authenticated request (res.locals.jwtData). In multi-tenant mode its role is
 * the effective role of the request (PermissionService.rolesOf: the role in the active organization,
 * the platform super admin keeps its own) and platform_role keeps the role of the platform, so every
 * permission check, owner rule and level of the request uses the role of the organization. In
 * single mode it is the token as it is.
 */
export function requestIdentityOf(decoded: JWTObject): JWTObject {
    if (!isMultiTenant()) {
        return decoded;
    }
    const platformRole = decoded.platform_role ?? decoded.role;
    const effective = getPermissionService().rolesOf(decoded)[0] ?? platformRole;
    return { ...decoded, role: effective, platform_role: platformRole };
}
