import ConfigManager from "@TenshiJS/config/ConfigManager";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { isUiKey } from "@TenshiJS/rbac/PermissionCatalog";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { organizationNameOf } from "@TenshiJS/tenancy/Memberships";
import { PreferenceService } from "@TenshiJS/preferences/PreferenceService";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import { creationDeniedFor } from "@TenshiJS/builtin/organization/services/OrganizationCreation";

/*
    The context of a session (GET /me/context): everything a web needs on every request in one answer, so it
    can build its menu and its guards with one call. The role and its permissions come from the cache of
    PermissionService (no query of their own); the rest is one read of the account, one of the preferences and,
    in multi-tenant mode, one of the name of the organization.
*/

/** The answer of GET /me/context. */
export interface SessionContext {
    user: { id: string; email: string; name: string };
    role: { code: string; name: string | null; level: number; system_key: string | null };
    /** Multi-tenant: the active organization and the role the user has there; null in single mode or with none chosen */
    organization: { id: string; name: string | null; role: string } | null;
    /** Whether the account may create a company now (platform role + switch + limit); false in single mode */
    can_create_organization: boolean;
    permissions: Array<{ key: string; scope: string }>;
    ui: string[];
    /** The names of the modules that are on */
    modules: string[];
    tenancy: "single" | "multi";
    preferences: { locale: string; theme: string };
    /** The policy of the open sessions (AUTH.SESSIONS): the screen of sessions explains it */
    sessions: { max_per_user: number; on_limit: "close_oldest" | "refuse_new" };
}

export class ContextService {

    constructor(private readonly users: UserRepository = new UserRepository(),
                private readonly preferences: PreferenceService = new PreferenceService()) {}

    /** The context of the user of [jwt] (the identity of the request: its role is the effective one). */
    async contextOf(jwt: JWTObject): Promise<SessionContext> {
        const config = ConfigManager.getInstance().getConfig();
        const permissions = getPermissionService();
        const roleCode = String(jwt.role ?? "");
        const organizationId = typeof jwt.org === "string" && jwt.org !== "" ? jwt.org : null;
        // Roles per company: the role and its permissions are the company's version of it
        const role = await permissions.roleOf(roleCode, organizationId);
        const granted = await permissions.permissionsOf(roleCode, organizationId);
        const userId = String(jwt.id);
        const account: any = await this.users.findById(userId, true);

        const organization = organizationId === null ? null : {
            id: organizationId,
            name: await organizationNameOf(organizationId),
            role: String(jwt.org_role ?? roleCode),
        };

        return {
            user: {
                id: userId,
                email: String(account?.email ?? jwt.email ?? ""),
                name: [account?.first_name, account?.last_name].filter(part => typeof part === "string" && part.trim() !== "").join(" ").trim(),
            },
            role: { code: roleCode, name: role?.name ?? null, level: await permissions.levelOf(roleCode, organizationId), system_key: role?.systemKey ?? null },
            organization,
            can_create_organization: isMultiTenant() && (await creationDeniedFor(userId, String(jwt.platform_role ?? jwt.role ?? ""))) === null,
            permissions: granted.filter(permission => !isUiKey(permission.key)),
            ui: granted.filter(permission => isUiKey(permission.key)).map(permission => permission.key),
            modules: moduleRegistry.list().filter(definition => moduleRegistry.isActive(definition.name)).map(definition => definition.name).sort(),
            tenancy: isMultiTenant() ? "multi" : "single",
            preferences: await this.preferencesOf(userId, config.SERVER.DEFAULT_LANGUAGE),
            sessions: { max_per_user: config.AUTH.SESSIONS.MAX_PER_USER, on_limit: config.AUTH.SESSIONS.ON_LIMIT },
        };
    }

    /** The locale and the theme of the user: its preferences when the module preferences is on, else the defaults. */
    private async preferencesOf(userId: string, defaultLocale: string): Promise<{ locale: string; theme: string }> {
        if (!moduleRegistry.isActive("preferences")) return { locale: defaultLocale, theme: "system" };
        const all = await this.preferences.getAll(userId);
        return {
            locale: typeof all.language === "string" ? all.language : defaultLocale,
            theme: typeof all.theme === "string" ? all.theme : "system",
        };
    }
}
