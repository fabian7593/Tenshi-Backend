import { config } from "@TenshiJS/index";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";

/*
    Who runs the platform, for the notices that are theirs: something waits for their decision, or a setting makes the SaaS lose money.
*/

/** The active super admins (the role of SERVER.SUPER_ADMIN_ROLE or the system role super_admin). */
export async function superAdminIds(): Promise<string[]> {
    const rows: Array<{ id: string }> = await (await Database.getInstance()).query(
        "SELECT u.id FROM users u LEFT JOIN roles r ON r.code = u.role_code AND r.is_deleted = 0 " +
        "WHERE (u.role_code = ? OR r.system_key = 'super_admin') AND u.account_status = 'active' AND u.is_deleted = 0",
        [config.SERVER.SUPER_ADMIN_ROLE]);
    return rows.map(row => String(row.id));
}

/**
 * The people of the platform who may do [permission] ("payment.update") on everybody's rows: the super admins and the users whose role
 * has it. A permission of a company never counts, so nobody of a customer is told about another one.
 */
export async function platformPeopleWith(permission: string): Promise<string[]> {
    const rows: Array<{ id: string }> = await (await Database.getInstance()).query(
        "SELECT DISTINCT u.id FROM users u INNER JOIN roles r ON r.code = u.role_code AND r.is_deleted = 0 AND r.organization_id IS NULL " +
        "INNER JOIN role_permissions rp ON rp.role_id = r.id AND rp.scope = 'all' " +
        "INNER JOIN permissions p ON p.id = rp.permission_id AND p.code = ? AND p.scope = 'platform' " +
        "WHERE u.account_status = 'active' AND u.is_deleted = 0", [permission]);
    return [...new Set([...await superAdminIds(), ...rows.map(row => String(row.id))])];
}
