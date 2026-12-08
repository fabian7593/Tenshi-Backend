import { SessionEndReason } from "@TenshiJS/entity/UserSession";
import { UserSessionService } from "@TenshiJS/builtin/auth/services/UserSessionService";

/*
    Ends the sessions the team of an agency holds inside its client workspaces (2.1l.2). The access of an agency person is worked out
    when they enter and the token carries the role, so when the person is removed or changes role in the agency, or a rule or an
    assignment changes, their tokens in the workspaces must stop at once: that is how the revocation reaches them.
*/

/**
 * Ends the sessions of [userId] (null = the whole team) in the client workspaces of the agency [agencyId] (only [clientId] when given).
 * Returns the ids (the caller passes them to markSessionsEnded after the commit). It runs with the shape off too: a session that came through an agency must end even if the switch was turned off meanwhile.
 */
export async function endAgencyTeamSessions(sessions: UserSessionService, agencyId: string, userId: string | null,
                                            reason: SessionEndReason, endedBy: string | null, clientId: string | null = null): Promise<string[]> {
    return sessions.endAgencyAccess(agencyId, { userId, clientId }, reason, endedBy);
}
