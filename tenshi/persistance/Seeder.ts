/*
    Idempotent seeding helpers: create a row only when it does not exist, safe with several processes.
*/
import { DataSource } from "typeorm";
import { User } from "tenshi/entity/User";
import { AppConfig } from "tenshi/config/ConfigManager";
import { hashPassword } from "tenshi/utils/encryptionUtils";
import { superAdminProblems } from "tenshi/helpers/CredentialRules";

/** "invalid": the email or the password of SUPER_ADMIN do not follow the rules, so the account would not log in. */
export type SeedResult = "created" | "exists" | "skipped" | "invalid";

/** Duplicate key: another process (a cluster worker) created the same row first. */
function isDuplicateError(error: any): boolean {
    return error?.code === "ER_DUP_ENTRY" || Number(error?.errno) === 1062 || error?.code === "23505";
}

/**
 * The seed of the start of the server: seedSuperAdmin() and, when SUPER_ADMIN is not valid, a warning that names the keys and never their
 * values (npm run tenshi config check says what is missing). The server starts either way.
 */
export async function seedSuperAdminAtStart(dataSource: DataSource, config: AppConfig): Promise<SeedResult> {
    const result = await seedSuperAdmin(dataSource, config);
    if (result === "invalid") {
        console.warn("[tenshi] The super administrator was not created: SUPER_ADMIN.USER_EMAIL or SUPER_ADMIN.PASSWORD do not follow the rules of the email and the password.");
    }
    return result;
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
    // An account that cannot log in is worse than none: the problems are named by setup and config check
    if (superAdminProblems(config).length > 0) {
        return "invalid";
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
