/*
    The data a JWT of Tenshi carries (user id, email, role, organization).
*/

interface JWTObject {
    id: number|string;
    email: string;
    role: string;
    /** A6: user name claim (optional; useful for auditing without a database query) */
    user_name?: string | null;
    /** The id of the session (table user_sessions): closing it alone stops its tokens */
    sid?: string;
    /** A2b (multi-tenant): the active organization of the token and the role of the user there */
    org?: string;
    org_role?: string;
    /**
     * A support visit of the platform super admin to a company (see tenshi/tenancy/PlatformGuard.ts): m = mode (read or write), v = id of
     * the visit, u = when it ends (seconds since 1970). org is the company and org_role the role of its owner; there is no membership.
     */
    sup?: { m: "read" | "write"; v: string; u: number };
    /**
     * Only in res.locals.jwtData of a multi-tenant request (never signed): the role of the
     * platform, while role is the effective role of the request (see tenshi/tenancy/TenantClaims.ts)
     */
    platform_role?: string;
    /** Standard claims, present in verified tokens */
    iat?: number;
    exp?: number;
}

export default JWTObject;
