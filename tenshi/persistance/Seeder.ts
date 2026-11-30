/*
    Idempotent seeding helpers: create a row only when it does not exist, safe with several processes.
*/
import { DataSource } from "typeorm";
import { User } from "tenshi/entity/User";
import { AppConfig } from "tenshi/config/ConfigManager";
import { hashPassword } from "tenshi/utils/encryptionUtils";

export type SeedResult = "created" | "exists" | "skipped";

/** Duplicate key: another process (a cluster worker) created the same row first. */
function isDuplicateError(error: any): boolean {
    return error?.code === "ER_DUP_ENTRY" || Number(error?.errno) === 1062 || error?.code === "23505";
}

/**
 * Creates the super administrator of SUPER_ADMIN (email, password, names, user name) with the
 * role SERVER.SUPER_ADMIN_ROLE when it does not exist. It never changes an existing account.
 * Safe to run from several processes at once.
 */
export async function seedSuperAdmin(dataSource: DataSource, config: AppConfig): Promise<SeedResult> {
    const admin = config.SUPER_ADMIN;
    if (!admin?.USER_EMAIL || !admin?.PASSWORD) {
        return "skipped";
    }

    const users = dataSource.getRepository(User);
    if (await users.findOne({ where: { email: admin.USER_EMAIL } })) {
        return "exists";
    }

    const adminUser = new User();
    adminUser.email = admin.USER_EMAIL;
    adminUser.password = await hashPassword(admin.PASSWORD);
    adminUser.first_name = admin.FIRST_NAME;
    adminUser.last_name = admin.LAST_NAME;
    adminUser.user_name = admin.USERNAME;
    adminUser.role_code = config.SERVER.SUPER_ADMIN_ROLE;
    adminUser.is_active_from_email = true;
    adminUser.account_status = "active";

    try {
        await users.save(adminUser);
        return "created";
    } catch (error: any) {
        if (isDuplicateError(error)) {
            return "exists";
        }
        throw error;
    }
}
