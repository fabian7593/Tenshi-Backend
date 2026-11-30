import { IsNull } from "typeorm";
import { OAuthIdentity } from "@TenshiJS/entity/OAuthIdentity";
import { TwoFactorRecoveryCode } from "@TenshiJS/entity/TwoFactorRecoveryCode";
import { AuthTicket } from "@TenshiJS/entity/AuthTicket";
import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";
import { isModuleLoaded } from "@TenshiJS/modules/ModuleRegistry";

/*
    What the auth module keeps about a user: the linked login providers (oauth_identities), the 2FA
    recovery codes (only hashes) and the short-lived tickets of the login flows.

     - export: the linked providers and how many recovery codes are left (never the hashes);
     - erase: everything is deleted (nothing of it is needed once the account is closed).
*/
export const authPrivacyHandler: PrivacyHandler = {
    name: "login_methods",

    async export({ userId, manager }) {
        // The linked providers exist only when the module oauth is installed
        const identities = isModuleLoaded("oauth")
            ? await manager.getRepository(OAuthIdentity).find({ where: { user_id: userId }, order: { id: "ASC" } })
            : [];
        const recoveryCodesLeft = await manager.getRepository(TwoFactorRecoveryCode).count({ where: { user_id: userId, used_at: IsNull() } });
        return {
            oauth_identities: identities.map(identity => ({
                provider: identity.provider,
                email: identity.email,
                email_verified: Boolean(identity.email_verified),
                created_date: identity.created_date,
                last_login_at: identity.last_login_at,
            })),
            two_factor_recovery_codes_left: recoveryCodesLeft,
        };
    },

    async erase({ userId, manager }) {
        if (isModuleLoaded("oauth")) {
            await manager.getRepository(OAuthIdentity).delete({ user_id: userId });
        }
        await manager.getRepository(TwoFactorRecoveryCode).delete({ user_id: userId });
        await manager.getRepository(AuthTicket).delete({ user_id: userId });
    },
};
