import { IsNull } from "typeorm";
import { GenericRepository } from "@TenshiJS/modules/index";
import { Role } from "@TenshiJS/entity/Role";
import { Permission } from "@TenshiJS/entity/Permission";
import { PermissionScope } from "@TenshiJS/entity/RolePermission";
import { PermissionGrant } from "@TenshiJS/rbac/RoleGuard";

/*
    The roles of the database and their permissions (tables roles, role_permissions and permissions).
    Every method runs inside the transaction in course (withTransaction), so a change of a role and
    the move of the version stamp are committed together.
*/
export default class RoleDbRepository extends GenericRepository {

    constructor() {
        super(Role);
    }

    /** The role [code] (also a deleted one when [includeDeleted]: its code stays taken). */
    async findByCodeOrNull(code: string, includeDeleted: boolean = false): Promise<Role | null> {
        await this.ready();
        // The roles of the platform: a company's role (organization_id) has its own routes (OrganizationRoleService)
        const where: Record<string, unknown> = { code, organization_id: IsNull() };
        if (!includeDeleted) where.is_deleted = 0;
        return (await this.getRepository().findOne({ where })) ?? null;
    }

    /** The permissions of the role [roleId]: key -> scope. */
    async grantsOf(roleId: number): Promise<Map<string, PermissionScope>> {
        const manager = await this.getEntityManager();
        const rows = await manager.query(
            "SELECT p.code, rp.scope FROM role_permissions rp INNER JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ?",
            [roleId]);
        return new Map(rows.map((row: any) => [String(row.code), row.scope === "own" ? "own" : "all"]));
    }

    /** The ids of the permissions [keys] that exist (not deleted). */
    async permissionIds(keys: string[]): Promise<Map<string, number>> {
        if (keys.length === 0) return new Map();
        const manager = await this.getEntityManager();
        const rows = await manager.getRepository(Permission).createQueryBuilder("p")
            .select(["p.id", "p.code"]).where("p.code IN (:...keys) AND p.is_deleted = 0", { keys }).getMany();
        return new Map(rows.map(row => [row.code, row.id]));
    }

    /** Replaces every permission of the role [roleId] with [grants] (their keys must exist). */
    async replaceGrants(roleId: number, grants: PermissionGrant[]): Promise<void> {
        const manager = await this.getEntityManager();
        const ids = await this.permissionIds(grants.map(grant => grant.key));
        await manager.query("DELETE FROM role_permissions WHERE role_id = ?", [roleId]);
        const rows = grants.filter(grant => ids.has(grant.key));
        if (rows.length > 0) {
            // Only "(?, ?, ?)" groups: every value goes as a parameter
            const placeholders = rows.map(() => "(?, ?, ?)").join(", ");
            await manager.query(`INSERT INTO role_permissions (role_id, permission_id, scope) VALUES ${placeholders}`,
                rows.flatMap(grant => [roleId, ids.get(grant.key), grant.scope]));
        }
    }

    /** No role is the default one any more (before another one becomes it). */
    async clearDefault(): Promise<void> {
        const manager = await this.getEntityManager();
        await manager.query("UPDATE roles SET is_default = 0 WHERE is_default = 1 AND organization_id IS NULL");
    }

    /** How many accounts (not deleted) have the role [code]. */
    async countUsers(code: string): Promise<number> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT COUNT(*) AS n FROM users WHERE role_code = ? AND is_deleted = 0", [code]);
        return Number(rows?.[0]?.n) || 0;
    }

    /** Deletes the role [roleId] (logically: its code stays taken) and its permissions. */
    async removeRole(roleId: number): Promise<void> {
        const manager = await this.getEntityManager();
        await manager.query("UPDATE roles SET is_deleted = 1, is_default = 0 WHERE id = ?", [roleId]);
        await manager.query("DELETE FROM role_permissions WHERE role_id = ?", [roleId]);
    }
}
