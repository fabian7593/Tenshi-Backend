import { Consent } from "@TenshiJS/entity/Consent";
import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";

/*
    The consents of a user (table consents).
     - export: the whole history (granted and revoked);
     - erase: deleted with the account. If your laws ask you to keep the proof of a consent after the
       account is closed, replace this eraser with one that keeps the rows anonymized.
*/
export const consentPrivacyHandler: PrivacyHandler = {
    name: "consents",

    async export({ userId, manager }) {
        const consents = await manager.getRepository(Consent).find({ where: { user_id: userId }, order: { granted_at: "ASC", id: "ASC" } });
        return consents.map(consent => ({
            type: consent.type, version: consent.version, granted_at: consent.granted_at,
            revoked_at: consent.revoked_at, ip_address: consent.ip_address,
        }));
    },

    async erase({ userId, manager }) {
        await manager.getRepository(Consent).delete({ user_id: userId });
    },
};
