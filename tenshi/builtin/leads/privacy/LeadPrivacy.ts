import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";

/*
    Somebody who left their email on the landing page may open an account later: what they wrote there is theirs too. It goes with their export
    (never the notes of the team) and it is deleted with the account. It is found by the email, the only thing they have in common.
*/
const OF_THE_USER = "email = (SELECT LOWER(u.email) FROM users u WHERE u.id = ?)";

export const leadPrivacyHandler: PrivacyHandler = {
    name: "leads",

    async export({ userId, manager }) {
        return manager.query(`SELECT kind, email, name, company, message, language, created_date FROM leads WHERE ${OF_THE_USER} ORDER BY id`, [userId]);
    },

    async erase({ userId, manager }) {
        await manager.query(`DELETE FROM leads WHERE ${OF_THE_USER}`, [userId]);
    },
};
