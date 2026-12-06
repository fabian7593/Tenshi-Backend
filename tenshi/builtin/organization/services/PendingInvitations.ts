import { OrganizationInvitationRepository } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";

/**
 * How many invitations wait for [user] (the number GET /me/invitations would list): pending, not expired, of an active
 * company where the account is not a member yet. 0 for an account whose email is not proven (verified_at), because with
 * AUTH.REQUIRE_EMAIL_CONFIRMATION off anyone could open an account with somebody else's email.
 */
export async function pendingInvitationCount(
    user: { id: string | number; email?: string | null; verified_at?: Date | string | null } | null,
    invitations: OrganizationInvitationRepository = new OrganizationInvitationRepository(),
): Promise<number> {
    if (!user || user.verified_at === null || user.verified_at === undefined) return 0;
    const email = String(user.email ?? "").trim().toLowerCase();
    if (email === "") return 0;
    return invitations.pendingCountForEmail(email, String(user.id));
}
