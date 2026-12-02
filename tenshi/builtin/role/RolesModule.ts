import { defineModule } from "@TenshiJS/modules/defineModule";
import { Role } from "@TenshiJS/entity/Role";
import { Permission } from "@TenshiJS/entity/Permission";
import { RolePermission } from "@TenshiJS/entity/RolePermission";
import RoleRoutes from "@TenshiJS/builtin/role/routers/RoleRoutes";
import RbacRoutes from "@TenshiJS/builtin/role/routers/RbacRoutes";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";

/**
 * Core module roles: the roles and their permissions in the database (tables roles, permissions and
 * role_permissions, see tenshi/rbac). The seed only adds what is missing (tenshi/rbac/RbacSeeder.ts); the roles.json of Tenshi 1.x is
 * brought in once with npm run roles:import. The levels: nobody manages a role or user of their level or higher. Always on.
 */
export const rolesModule = defineModule({
    name: "roles",
    version: "2.0.0",
    description: "The roles and their permissions",
    core: true,
    routes: () => [new RoleRoutes(), new RbacRoutes()],
    entities: [Role, Permission, RolePermission],
    // Roles.is_org_assignable (the roles an organization may give)
    migrations: [coreModuleMigrationsDir("roles")],
    permissions: [
        // The roles are global templates (no row of an organization): the admin of an organization lists them to give one
        { module: "ROLE", actions: ["GET_ALL"], description: "See the roles and the permissions", scope: "organization" },
        // Only the super admin at first (it gives it to whoever it wants)
        { key: "role.manage", description: "Create, change and delete roles and set their permissions", grantTo: [] },
        { key: "role.assign", description: "Give a role to a user (a role below the own level)" },
        { key: "ui.roles", description: "The screen of the roles and permissions" },
    ],
    auditedActions: ["role.created", "role.updated", "role.deleted", "role.permissions_changed", "user.role_changed"],
});
