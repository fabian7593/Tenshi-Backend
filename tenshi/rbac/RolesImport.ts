import { DataSource } from "typeorm";
import { bumpStamp } from "tenshi/cache/VersionStamps";
import { PERMISSION_KEY } from "tenshi/modules/defineModule";

/*
    The one-time import of the roles.json of Tenshi 1.x into the database (npm run roles:import).

    Since 2.0 the roles and their permissions live in the tables roles, permissions and
    role_permissions. An application that comes from 1.x still has its roles.json: this reads it once and
    ADDS what the database misses:
      - the roles that do not exist (level 50, no system role), with their name, description and is_public;
      - the permissions that do not exist (module "imported");
      - the permissions each role has in the file, as grants with the scope "all".
    It never removes or changes anything, so it can be run again (a second run adds nothing). The
    super admin gets no rows: it has every permission without them. The server never reads the file.

    The names of 1.x: a module "PAYMENT" with the function "UPDATE" is the permission "payment.update";
    a screen "PRODUCTS" is "ui.products".
*/

/** What the person running the command must write to go on. */
export const ROLES_IMPORT_CONFIRMATION = "import roles";

/** The level of the roles that come from the file (the system roles keep their own). */
const IMPORTED_ROLE_LEVEL = 50;

/** A role of the file, ready to import. */
export interface ImportedRole {
    code: string;
    name: string;
    description: string | null;
    isPublic: boolean;
    /** Permission keys ("payment.update", "ui.products") */
    permissions: string[];
}

/** What running the import would add or added. */
export interface RolesImportResult {
    rolesCreated: string[];
    /** Roles of the file that were already in the database (only their missing grants are added) */
    rolesFound: string[];
    permissionsCreated: string[];
    grantsAdded: number;
}

/** The file cannot be imported: the message says why. */
export class RolesFileError extends Error {}

const cut = (value: unknown, max: number): string | null =>
    value === undefined || value === null || String(value).trim() === "" ? null : String(value).trim().slice(0, max);

/**
 * The roles of a parsed roles.json, or a RolesFileError saying why it cannot be used: a "roles" list
 * where every role has a text code and a list of modules (each with a name and a function_list list
 * or null). Keys that are not valid permission names are left out.
 */
export function rolesFromFile(data: unknown): ImportedRole[] {
    const roles = (data as any)?.roles;
    if (!Array.isArray(roles)) throw new RolesFileError('it has no "roles" list');
    const seen = new Set<string>();
    return roles.map((role: any, index: number): ImportedRole => {
        if (typeof role?.code !== "string" || role.code.trim() === "") throw new RolesFileError(`roles[${index}] has no code`);
        if (!Array.isArray(role.modules)) throw new RolesFileError(`roles[${index}] (${role.code}) has no "modules" list`);
        const badModule = role.modules.findIndex((module: any) =>
            typeof module?.name !== "string" || (module.function_list !== null && !Array.isArray(module.function_list)));
        if (badModule !== -1) throw new RolesFileError(`roles[${index}].modules[${badModule}] needs a name and a function_list list`);
        const code = role.code.trim().slice(0, 100);
        if (seen.has(code)) throw new RolesFileError(`the role "${code}" is written twice`);
        seen.add(code);

        const keys: string[] = [];
        for (const module of role.modules) {
            for (const action of module.function_list ?? []) {
                keys.push(`${module.name}.${String(action)}`.trim().toLowerCase());
            }
        }
        for (const screen of Array.isArray(role.screens) ? role.screens : []) {
            keys.push(`ui.${String(screen?.name ?? "").trim().toLowerCase()}`);
        }
        return {
            code,
            name: cut(role.name, 150) ?? code,
            description: cut(role.description, 500),
            isPublic: role.is_public === true,
            permissions: [...new Set(keys.filter(key => PERMISSION_KEY.test(key)))],
        };
    });
}

/**
 * Adds the [roles] to the database (see the top of the file). With [apply] false it only reports what
 * it would add. The system roles must exist already (run the seed first, the command does).
 */
export async function importRoles(dataSource: DataSource, roles: ImportedRole[], apply: boolean): Promise<RolesImportResult> {
    const result: RolesImportResult = { rolesCreated: [], rolesFound: [], permissionsCreated: [], grantsAdded: 0 };
    const run = async (manager: DataSource["manager"]) => {
        const existing = new Map<string, { id: number; system_key: string | null }>();
        for (const row of await manager.query("SELECT id, code, system_key FROM roles WHERE organization_id IS NULL")) {
            existing.set(String(row.code), { id: Number(row.id), system_key: row.system_key ?? null });
        }
        const knownKeys = new Set<string>((await manager.query("SELECT code FROM permissions")).map((row: any) => String(row.code)));

        for (const role of roles) {
            let found = existing.get(role.code);
            if (found) {
                result.rolesFound.push(role.code);
            } else {
                result.rolesCreated.push(role.code);
                if (apply) {
                    await manager.query(
                        "INSERT INTO roles (code, name, description, level, system_key, is_public, is_default, is_org_assignable) VALUES (?, ?, ?, ?, NULL, ?, 0, 0)",
                        [role.code, role.name, role.description, IMPORTED_ROLE_LEVEL, role.isPublic ? 1 : 0]);
                    const [created] = await manager.query("SELECT id FROM roles WHERE code = ? AND organization_id IS NULL", [role.code]);
                    found = { id: Number(created.id), system_key: null };
                    existing.set(role.code, found);
                }
            }
            for (const key of role.permissions) {
                if (!knownKeys.has(key)) {
                    knownKeys.add(key);
                    result.permissionsCreated.push(key);
                    if (apply) {
                        await manager.query("INSERT IGNORE INTO permissions (code, module, description, is_scoped) VALUES (?, 'imported', NULL, ?)",
                            [key, key.startsWith("ui.") ? 0 : 1]);
                    }
                }
            }
            // The super admin has every permission without rows
            if (found?.system_key === "super_admin") continue;
            for (const key of role.permissions) {
                if (apply && found) {
                    const granted = await manager.query(
                        "INSERT IGNORE INTO role_permissions (role_id, permission_id, scope) SELECT ?, id, 'all' FROM permissions WHERE code = ?",
                        [found.id, key]);
                    result.grantsAdded += Number(granted?.affectedRows ?? 0);
                } else if (!apply) {
                    result.grantsAdded += 1;
                }
            }
        }
        if (apply && (result.rolesCreated.length > 0 || result.permissionsCreated.length > 0 || result.grantsAdded > 0)) {
            await bumpStamp("permissions", manager);
        }
    };
    if (apply) {
        await dataSource.transaction(run);
    } else {
        await run(dataSource.manager);
    }
    return result;
}
