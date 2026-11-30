import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";

/*
    The logs (table logs) keep the user id and the IP of the requests of a user.
     - export: the login history (what the account did is visible to its owner);
     - erase: the logs are KEPT (they are the record of what happened on the server) but anonymized:
       the user id becomes the random anonymous id of the deletion and the IP is removed.
*/
export const logPrivacyHandler: PrivacyHandler = {
    name: "login_history",

    async export({ userId, manager }) {
        return manager.query(
            "SELECT created_date, message, ip_address, platform, environment FROM logs WHERE user_id = ? AND action = 'LoginTracking' ORDER BY id DESC LIMIT 500",
            [userId]);
    },

    async erase({ userId, manager, anonymousId }) {
        await manager.query("UPDATE logs SET user_id = ?, ip_address = NULL, device_information = NULL WHERE user_id = ?", [anonymousId, userId]);
    },
};
