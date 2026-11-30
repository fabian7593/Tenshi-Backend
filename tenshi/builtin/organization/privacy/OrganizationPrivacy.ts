import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";

/**
 * The memberships of a user (multi-tenant) in the export and the erasure of its personal
 * data. They are the user's own rows in every organization, so they are read by user_id. The erasure
 * runs after the users module checked that the account is not the last owner of an organization
 * (RoleGuard, rule 5): it never leaves an organization without an owner.
 */
export const organizationPrivacyHandler: PrivacyHandler = {
    name: "organizations",
    export: async ({ userId, manager }) => ({
        memberships: await manager.query(
            "SELECT m.organization_id, o.name AS organization_name, m.role_code, m.status, m.created_date " +
            "FROM organization_members m LEFT JOIN organizations o ON o.id = m.organization_id " +
            "WHERE m.user_id = ? ORDER BY m.created_date", [userId]),
    }),
    erase: async ({ userId, manager }) => {
        await manager.query("DELETE FROM organization_members WHERE user_id = ?", [userId]);
    },
};
