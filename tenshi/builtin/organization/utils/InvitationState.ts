/*
    The state of an invitation as the API shows it: pending, accepted, expired or canceled.

    The database keeps pending, accepted and revoked (an invitation never changes by itself when time
    passes). "expired" is calculated from expires_at, so it is right at every read without a job;
    "canceled" is the revoked ones (the word the screens use).
*/

export type InvitationState = "pending" | "accepted" | "expired" | "canceled";

/** The state of an invitation row (status as the database keeps it, and its expires_at) at [now]. */
export function invitationState(row: { status: string; expires_at: Date | string }, now: number = Date.now()): InvitationState {
    if (row.status === "accepted") return "accepted";
    if (row.status === "revoked") return "canceled";
    return new Date(row.expires_at).getTime() <= now ? "expired" : "pending";
}

/** An invitation can be sent again while it is pending or expired (never once it was accepted or canceled). */
export function canResendInvitation(state: InvitationState): boolean {
    return state === "pending" || state === "expired";
}
