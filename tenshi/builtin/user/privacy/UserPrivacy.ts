import { User } from "@TenshiJS/entity/User";
import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";
import { hashPassword } from "@TenshiJS/utils/encryptionUtils";
import { randomToken } from "@TenshiJS/security/randomTokens";
import { assertKeepsAnActiveSuperAdmin } from "@TenshiJS/rbac/RoleGuard";

/*
    The profile of the user (table users).

     - export: the profile, without what is not "data about the person" but a credential: the password
       hash, the tokens of the emailed links and the 2FA secret are never exported.
     - erase: the row is kept (other tables point to it) but anonymized: no name, email, phone,
       address, birth date or picture; an unknown password; the account closed and marked as deleted;
       every session closed (sessions_valid_after).
*/

/** The columns of the profile that are exported (never credentials). */
const EXPORTED_FIELDS: Array<keyof User> = [
    "id", "card_id", "first_name", "last_name", "user_name", "email", "phone_number", "bio", "gender", "birth_date",
    "country_iso_code", "city_name", "postal_code", "latitude", "longitude", "role_code", "language",
    "profile_picture_url", "account_status", "is_active_from_email", "two_factor_enabled", "has_password",
    "last_login_at", "login_ip_address", "created_date", "updated_date", "verified_at",
];

export const userPrivacyHandler: PrivacyHandler = {
    name: "profile",

    async export({ userId, manager }) {
        const user = await manager.getRepository(User).findOne({ where: { id: userId } });
        if (!user) return null;
        const profile: Record<string, unknown> = {};
        for (const field of EXPORTED_FIELDS) {
            profile[field] = (user as any)[field] ?? null;
        }
        return profile;
    },

    async erase({ userId, manager, anonymousId }) {
        // The last active super admin cannot delete its account (there must always be one)
        await assertKeepsAnActiveSuperAdmin(manager, userId, { active: false });
        await manager.getRepository(User).update(userId, {
            // Unique columns get values nobody can have: the email of an invalid domain (RFC 2606)
            email: `${anonymousId}@deleted.invalid`,
            user_name: null as any,
            first_name: "Deleted",
            last_name: "User",
            card_id: null, phone_number: null, bio: null as any, gender: null, birth_date: null,
            country_iso_code: null, city_name: null, postal_code: null, latitude: null, longitude: null,
            profile_picture_url: null, login_ip_address: null, last_login_at: null,
            password: await hashPassword(randomToken(32)),
            has_password: false,
            forgot_password_token: null, active_register_token: null,
            pending_email: null, pending_email_token_hash: null, pending_email_expires_at: null,
            two_factor_enabled: false, two_factor_type: null, two_factor_secret: null, two_factor_last_step: null,
            is_active_from_email: false,
            account_status: "closed",
            is_deleted: true,
            // Every token signed until now stops working (the next second, to include this one)
            sessions_valid_after: Math.floor(Date.now() / 1000) + 1,
        });
    },
};
