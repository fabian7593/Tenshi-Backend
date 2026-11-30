import { IsNull } from "typeorm";
import { UserSession } from "@TenshiJS/entity/UserSession";
import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";

/*
    The sessions of a user (table user_sessions): when, from where (IP, user agent, device) and how
    it logged in.

     - export: every session (never a token: the table has none);
     - erase: the open ones end, and every row is kept anonymized (the anonymous id, no IP, user
       agent or device), so the login statistics still add up.
*/
export const sessionPrivacyHandler: PrivacyHandler = {
    name: "sessions",

    async export({ userId, manager }) {
        const sessions = await manager.getRepository(UserSession).find({ where: { user_id: userId }, order: { started_at: "DESC" } });
        return sessions.map(session => ({
            method: session.method, provider: session.provider, two_factor: Boolean(Number(session.two_factor)),
            ip_address: session.ip_address, user_agent: session.user_agent, device: session.device,
            started_at: session.started_at, last_activity_at: session.last_activity_at, ended_at: session.ended_at,
            end_reason: session.end_reason,
        }));
    },

    async erase({ userId, manager, anonymousId }) {
        const repository = manager.getRepository(UserSession);
        await repository.update({ user_id: userId, ended_at: IsNull() }, { ended_at: new Date(), end_reason: "account_deleted" });
        await repository.update({ user_id: userId }, { user_id: anonymousId, ip_address: null, user_agent: null, device: null, ended_by: null });
    },
};
