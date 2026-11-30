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
     * Only in res.locals.jwtData of a multi-tenant request (never signed): the role of the
     * platform, while role is the effective role of the request (see tenshi/tenancy/TenantClaims.ts)
     */
    platform_role?: string;
    /** Standard claims, present in verified tokens */
    iat?: number;
    exp?: number;
}

export default JWTObject;
