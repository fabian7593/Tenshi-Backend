import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";

/*
    The audit trail (table audit_logs) is KEPT when an account is deleted (it is the record of who did
    what), but anonymized:
     - the rows about the user (its account, its consents...: entity_id is the user id): the id
       becomes the anonymous id of the deletion and the changes (which held profile values) are
       replaced by { "anonymized": true };
     - the rows the user did: the actor becomes the anonymous id, without IP;
     - any other mention of the user id inside the changes (the user_id of a document it uploaded)
       becomes the anonymous id too.
    Nothing is exported: the audit is a record of the server, and the export already holds the data.
*/
export const auditPrivacyHandler: PrivacyHandler = {
    name: "audit",

    async erase({ userId, manager, anonymousId }) {
        await manager.query(
            "UPDATE audit_logs SET changes = ?, entity_id = ? WHERE entity_id = ?",
            [JSON.stringify({ anonymized: true }), anonymousId, userId]);
        await manager.query(
            "UPDATE audit_logs SET actor_id = ?, ip_address = NULL WHERE actor_id = ?",
            [anonymousId, userId]);
        // The user id is a UUID: replacing the text cannot touch anything else
        await manager.query(
            "UPDATE audit_logs SET changes = REPLACE(changes, ?, ?) WHERE changes LIKE ?",
            [userId, anonymousId, `%${userId}%`]);
    },
};
