import { UserPreference } from "@TenshiJS/entity/UserPreference";
import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";

/*
    The preferences of a user (table user_preferences): exported as { key: value }, deleted with the
    account.
*/
export const preferencePrivacyHandler: PrivacyHandler = {
    name: "preferences",

    async export({ userId, manager }) {
        const rows = await manager.getRepository(UserPreference).find({ where: { user_id: userId }, order: { pref_key: "ASC" } });
        const values: Record<string, unknown> = {};
        for (const row of rows) {
            try {
                values[row.pref_key] = JSON.parse(row.value);
            } catch {
                values[row.pref_key] = row.value;
            }
        }
        return values;
    },

    async erase({ userId, manager }) {
        await manager.query("DELETE FROM user_preferences WHERE user_id = ?", [userId]);
    },
};
