import ConfigManager from "tenshi/config/ConfigManager";

/**
 * A7: the role code of the super administrator (SERVER.SUPER_ADMIN_ROLE). That role has every
 * permission and skips the dynamic (owner) validation.
 */
export function getSuperAdminRole(): string | null {
    return ConfigManager.getInstance().getConfig().SERVER.SUPER_ADMIN_ROLE ?? null;
}

/** Whether [role] is the super administrator role. */
export function isSuperAdminRole(role: string | null | undefined): boolean {
    const superAdminRole = getSuperAdminRole();
    return role !== null && role !== undefined && superAdminRole !== null && role === superAdminRole;
}
