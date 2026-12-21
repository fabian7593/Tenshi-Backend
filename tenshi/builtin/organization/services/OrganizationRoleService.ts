import { EntityManager } from "typeorm";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { bumpStamp } from "@TenshiJS/cache/VersionStamps";
import { PermissionScope } from "@TenshiJS/rbac/PermissionCatalog";
import { PermissionInfo, PermissionService, RoleInfo, getPermissionService } from "@TenshiJS/rbac/PermissionService";
import {
    PermissionGrant, RoleActor, RoleRuleError, assertCanGrant, assertCanManageLevel, permissionsHeldBy,
} from "@TenshiJS/rbac/RoleGuard";
import { roleNameIn, roleTextChange, roleTextIn } from "@TenshiJS/rbac/RoleTexts";
import { Language } from "@TenshiJS/i18n/Languages";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import { OrganizationRuleError } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";
import { COMPANY_ROLES_MAX, CompanyRoleBody } from "@TenshiJS/builtin/organization/validations/OrganizationRoleValidations";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";

/*
    The roles of one company (roles per company, spec 110). A company may

      - edit a copy of a global template marked org_editable (the first edit makes the copy: same code, based_on = the
        template, so its members keep their role and simply get the company's version) and reset it to the template;
      - make roles of its own, at levels 11 to 59.

    Everything is behind TENANCY.ORG_CUSTOM_ROLES (off = 409 custom_roles_disabled; the roles already made stay stored and
    the members work with the template, see PermissionService.effectiveRole). The rules, all checked here:

      0. What a person sees: the roles BELOW its level, and its own role. A role at its level or above is not listed, and
         asking for it (or changing it) answers 404 as if it did not exist: the hierarchy of the company is not shown.
      1. The level rule: an actor manages only roles BELOW its own level, so an admin never touches the owner, another
         admin or the admin role, and the owner role cannot be edited by anybody (it is not org_editable).
      2. Nobody adds a permission they do not have (and with a scope at least as wide), and a permission of the whole
         platform never goes into a company's role (only the "organization" scope does).
      3. Two changes at the same moment are done one after the other: every change locks the row of the company.

    Every change moves the stamp "roles:<organization>" inside its transaction, so the other processes load that company's
    roles again, and publishes an event the audit records.
*/

/** What a role of the company looks like in the list and in the detail. */
export interface CompanyRoleView {
    code: string;
    name: string;
    description: string | null;
    level: number;
    /** template: the global one; customized: the company's copy of a template; own: made by the company */
    kind: "template" | "customized" | "own";
    based_on: string | null;
    /** The name of that template as the person reads it, for the screens; null for a role that is not a copy */
    based_on_name: string | null;
    /** The company may give it to its members */
    assignable: boolean;
    /** A template the company can copy and edit (or a copy / own role, always) */
    editable: boolean;
    /** false: an own role that the switch TENANCY.ORG_CUSTOM_ROLES being off leaves aside (the members work with the template) */
    in_effect: boolean;
    permission_count: number;
    members_count: number;
    permissions?: Array<{ key: string; scope: PermissionScope }>;
}

const notFound = () => new OrganizationRuleError("not_found", "The role does not exist in this organization");

export class OrganizationRoleService {

    constructor(private readonly permissions: PermissionService = getPermissionService()) {}

    private enabled(): boolean {
        return ConfigManager.getInstance().getConfig().TENANCY.ORG_CUSTOM_ROLES;
    }

    private assertEnabled(): void {
        if (!this.enabled()) {
            throw new OrganizationRuleError("custom_roles_disabled", "The roles of the company are turned off (TENANCY.ORG_CUSTOM_ROLES): the members work with the role templates");
        }
    }

    /** The members (not removed) of the company by role code: one grouped query for the whole list. */
    private async memberCounts(organizationId: string): Promise<Map<string, number>> {
        const manager = (await import("@TenshiJS/persistance/TypeORMConnection")).Database;
        const dataSource = await manager.getInstance();
        const rows: Array<{ role_code: string; n: unknown }> = await dataSource.query(
            "SELECT role_code, COUNT(*) AS n FROM organization_members WHERE organization_id = ? AND status <> 'removed' AND is_deleted = 0 GROUP BY role_code", [organizationId]);
        return new Map(rows.map(row => [String(row.role_code), Number(row.n)]));
    }

    /** Rule 0: the roles below the actor's level and its own role (the platform super admin sees every one). */
    private visible(actor: RoleActor, role: { code: string; level: number }): boolean {
        return actor.isSuperAdmin || role.level < actor.level || role.code === actor.roleCode;
    }

    private view(role: RoleInfo, kind: CompanyRoleView["kind"], actor: RoleActor, members: Map<string, number>, language: Language, withPermissions: boolean,
                 templates: readonly RoleInfo[]): CompanyRoleView {
        const enabled = this.enabled();
        const editable = enabled && kind !== "template" ? true : enabled && role.orgEditable === true;
        const view: CompanyRoleView = {
            code: role.code, ...roleTextIn(role, language), level: role.level, kind, based_on: role.basedOn ?? null,
            based_on_name: role.basedOn ? roleNameIn(templates.find(template => template.code === role.basedOn) ?? null, language) : null,
            assignable: role.isOrgAssignable === true,
            // Only what the actor may manage (the level rule) is editable for it
            editable: editable && (actor.isSuperAdmin || role.level < actor.level),
            in_effect: kind !== "own" || enabled,
            permission_count: role.permissions.size,
            members_count: members.get(role.code) ?? 0,
        };
        if (withPermissions) {
            view.permissions = [...role.permissions.entries()].map(([key, scope]) => ({ key, scope })).sort((a, b) => a.key.localeCompare(b.key));
        }
        return view;
    }

    /**
     * GET /organization_role/get_all: the roles the company can give (its own version of each template, and its own roles)
     * that the actor may see: the ones below its level, and its own (rule 0). The texts of the roles Tenshi ships come in [language].
     */
    async list(actor: RoleActor, organizationId: string, language: Language): Promise<CompanyRoleView[]> {
        const members = await this.memberCounts(organizationId);
        const own = new Map((await this.permissions.organizationRoles(organizationId)).map(role => [role.code, role]));
        const views: CompanyRoleView[] = [];
        const templates = await this.permissions.roles();
        for (const template of templates) {
            // The templates a company can give, and the ones it can edit
            if (template.isOrgAssignable !== true && template.orgEditable !== true) continue;
            const copy = own.get(template.code);
            if (copy !== undefined && this.enabled()) views.push(this.view(copy, "customized", actor, members, language, false, templates));
            else views.push(this.view(template, "template", actor, members, language, false, templates));
            own.delete(template.code);
        }
        // What is left are roles of its own (and the copies when the switch is off: they stay stored, the template works)
        for (const role of own.values()) views.push(this.view(role, role.basedOn ? "customized" : "own", actor, members, language, false, templates));
        return views.filter(view => this.visible(actor, view)).sort((a, b) => b.level - a.level || a.code.localeCompare(b.code));
    }

    /** GET /organization_role/get?code=: one role with its permissions. */
    async get(actor: RoleActor, organizationId: string, code: string, language: Language): Promise<CompanyRoleView> {
        const role = await this.permissions.roleOf(code, organizationId);
        if (role === null || (role.systemKey === "super_admin") || (role.organizationId == null && role.isOrgAssignable !== true && role.orgEditable !== true)) throw notFound();
        if (!this.visible(actor, role)) throw notFound();
        const kind = role.organizationId ? (role.basedOn ? "customized" : "own") : "template";
        return this.view(role, kind, actor, await this.memberCounts(organizationId), language, true, await this.permissions.roles());
    }

    //*************************************** */
    //   The rules
    //*************************************** */

    /** The row of the company is locked until the commit: two changes at the same moment are done one after the other. */
    private async lock(manager: EntityManager, organizationId: string): Promise<void> {
        const rows: unknown[] = await manager.query("SELECT id FROM organizations WHERE id = ? FOR UPDATE", [organizationId]);
        if (rows.length === 0) throw new OrganizationRuleError("not_found", "The organization does not exist");
    }

    /**
     * GET /organization_role/permissions: the permissions a company role can hold (scope "organization", module on), sorted by
     * module and key, each with what the actor may give of it: "all", "own" (it holds it only for its own rows) or null (it
     * does not hold it). It is the same rule as assertGrants / assertCanGrant, so the screen and the server agree.
     */
    async givablePermissions(actor: RoleActor): Promise<Array<{ permission: PermissionInfo; canGive: PermissionScope | null }>> {
        const held = await permissionsHeldBy(actor, this.permissions);
        return (await this.permissions.catalog())
            .filter(permission => (permission.scope ?? "platform") === "organization" && moduleRegistry.isActive(permission.module))
            .sort((a, b) => a.module.localeCompare(b.module) || a.key.localeCompare(b.key))
            .map(permission => ({ permission, canGive: actor.isSuperAdmin ? "all" : (held.get(permission.key) ?? null) }));
    }

    /**
     * Rule 2: [next] are the permissions the role will have, [current] the ones it has. Only what is ADDED needs checking
     * (taking one away is always allowed): it must exist, be of the "organization" scope, and be held by the actor with a
     * scope at least as wide.
     */
    private async assertGrants(actor: RoleActor, current: ReadonlyMap<string, PermissionScope>, next: PermissionGrant[]): Promise<void> {
        const catalog = await this.permissions.catalog();
        const added = next.filter(grant => current.get(grant.key) !== grant.scope && !(current.get(grant.key) === "all" && grant.scope === "own"));
        const byKey = new Map(catalog.map(permission => [permission.key, permission]));
        for (const grant of added) {
            const permission = byKey.get(grant.key);
            if (permission !== undefined && (permission.scope ?? "platform") !== "organization") {
                throw new RoleRuleError("platform_permission", `The permission "${grant.key}" reaches the whole platform: a role of a company only has permissions of the organization`);
            }
        }
        assertCanGrant(actor, await permissionsHeldBy(actor, this.permissions), added, catalog);
    }

    private async replaceGrants(manager: EntityManager, roleId: number, grants: PermissionGrant[]): Promise<void> {
        await manager.query("DELETE FROM role_permissions WHERE role_id = ?", [roleId]);
        if (grants.length === 0) return;
        const ids: Array<{ id: number; code: string }> = await manager.query(
            "SELECT id, code FROM permissions WHERE code IN (?) AND is_deleted = 0", [grants.map(grant => grant.key)]);
        const idOf = new Map(ids.map(row => [String(row.code), Number(row.id)]));
        const rows = grants.filter(grant => idOf.has(grant.key));
        if (rows.length === 0) return;
        await manager.query(`INSERT INTO role_permissions (role_id, permission_id, scope) VALUES ${rows.map(() => "(?, ?, ?)").join(", ")}`,
            rows.flatMap(grant => [roleId, idOf.get(grant.key), grant.scope]));
    }

    /** After the commit: this process forgets the roles of the company (the others follow the stamp). */
    private changed(organizationId: string): void {
        this.permissions.invalidateOrganization(organizationId);
    }

    private async rowOf(manager: EntityManager, organizationId: string, code: string): Promise<{ id: number; level: number; based_on: string | null; is_org_assignable: number } | null> {
        const rows = await manager.query(
            "SELECT id, level, based_on, is_org_assignable FROM roles WHERE organization_id = ? AND code = ? AND is_deleted = 0 FOR UPDATE", [organizationId, code]);
        return rows[0] ?? null;
    }

    //*************************************** */
    //   Create, change, reset, delete
    //*************************************** */

    /** POST /organization_role/add: a role of the company's own (levels 11 to 59, below the actor). */
    async create(actor: RoleActor, organizationId: string, body: CompanyRoleBody, context: EventContext, language: Language): Promise<CompanyRoleView> {
        this.assertEnabled();
        const { input, grants } = body;
        const code = input.code as string;
        assertCanManageLevel(actor, input.level as number);
        // A code of a global role is a template (editing it makes the copy): never a new role
        if ((await this.permissions.roles()).some(role => role.code === code) || (await this.globalCodeTaken(code))) {
            throw new RoleRuleError("code_taken", "That code is a role of the platform: edit it to make your own version, or choose another code");
        }
        await this.assertGrants(actor, new Map(), grants ?? []);
        await withTransaction(async (manager) => {
            await this.lock(manager, organizationId);
            if (await this.rowOf(manager, organizationId, code) !== null) throw new RoleRuleError("code_taken", "A role with this code already exists");
            const [{ n }] = await manager.query("SELECT COUNT(*) AS n FROM roles WHERE organization_id = ? AND based_on IS NULL AND is_deleted = 0", [organizationId]);
            if (Number(n) >= COMPANY_ROLES_MAX) throw new OrganizationRuleError("roles_limit", `A company may have at most ${COMPANY_ROLES_MAX} roles of its own`);
            const result: any = await manager.query(
                "INSERT INTO roles (code, name, description, level, system_key, is_public, is_default, is_org_assignable, org_editable, organization_id, based_on) VALUES (?, ?, ?, ?, NULL, 0, 0, 1, 0, ?, NULL)",
                [code, input.name, input.description ?? null, input.level, organizationId]);
            await this.replaceGrants(manager, Number(result.insertId), grants ?? []);
            await bumpStamp(`roles:${organizationId}`, manager);
            await eventBus.publish("organization.role_created", { organizationId, roleCode: code, level: input.level as number, basedOn: null, context });
        });
        this.changed(organizationId);
        return this.get(actor, organizationId, code, language);
    }

    private async globalCodeTaken(code: string): Promise<boolean> {
        const { Database } = await import("@TenshiJS/persistance/TypeORMConnection");
        const rows = await (await Database.getInstance()).query("SELECT id FROM roles WHERE organization_id IS NULL AND code = ? LIMIT 1", [code]);
        return rows.length > 0;
    }

    /**
     * PUT /organization_role/edit?code=: a role of the company's own, or the copy of a template (made now when it does not
     * exist yet). A copy keeps the level of its template, and its texts by language until somebody writes another one in [language].
     */
    async update(actor: RoleActor, organizationId: string, code: string, body: CompanyRoleBody, context: EventContext, language: Language): Promise<CompanyRoleView> {
        this.assertEnabled();
        const { input, grants } = body;
        const template = (await this.permissions.roles()).find(role => role.code === code) ?? null;
        const existing = (await this.permissions.organizationRoles(organizationId)).find(role => role.code === code) ?? null;
        if (template === null && existing === null) throw notFound();
        if (!this.visible(actor, (existing ?? template)!)) throw notFound();
        if (existing === null && template !== null) {
            // Only the templates marked org_editable can be copied (never the owner role, never a platform role)
            if (template.orgEditable !== true || template.isOrgAssignable !== true) throw new RoleRuleError("not_editable", "This role is a template that a company cannot change");
        }
        const level = existing?.level ?? template!.level;
        assertCanManageLevel(actor, level);
        const isCopy = (existing?.basedOn ?? null) !== null || (existing === null && template !== null);
        if (isCopy && input.level !== undefined && input.level !== level) {
            throw new RoleRuleError("not_editable", "The level of a copy of a template is the level of the template");
        }
        if (input.level !== undefined) assertCanManageLevel(actor, input.level);

        const current: ReadonlyMap<string, PermissionScope> = (existing ?? template!).permissions;
        if (grants !== null) await this.assertGrants(actor, current, grants);

        const source = existing ?? template!;
        const texts = roleTextChange(source, input, language);
        const changes: Record<string, { from: unknown; to: unknown }> = { ...texts.changes };
        if (input.level !== undefined && input.level !== source.level) changes.level = { from: source.level, to: input.level };
        const after = grants === null ? null : new Map(grants.map(grant => [grant.key, grant.scope]));
        const added = after === null ? [] : [...after.keys()].filter(key => !current.has(key)).sort();
        const removed = after === null ? [] : [...current.keys()].filter(key => !after.has(key)).sort();
        const rescoped = after === null ? [] : [...after.keys()].filter(key => current.has(key) && current.get(key) !== after.get(key));
        if (Object.keys(changes).length === 0 && added.length + removed.length + rescoped.length === 0 && existing !== null) {
            return this.get(actor, organizationId, code, language);
        }

        await withTransaction(async (manager) => {
            await this.lock(manager, organizationId);
            // Read again under the lock: another change may have made the copy (or deleted the role) a moment ago
            let row = await this.rowOf(manager, organizationId, code);
            if (row === null) {
                if (template === null) throw notFound();
                const result: any = await manager.query(
                    "INSERT INTO roles (code, name, description, texts_key, level, system_key, is_public, is_default, is_org_assignable, org_editable, organization_id, based_on) VALUES (?, ?, ?, ?, ?, NULL, 0, 0, ?, 0, ?, ?)",
                    [code, template.name, template.description, template.textsKey ?? null, template.level, template.isOrgAssignable ? 1 : 0, organizationId, template.code]);
                row = { id: Number(result.insertId), level: template.level, based_on: template.code, is_org_assignable: template.isOrgAssignable ? 1 : 0 };
                // The copy starts with exactly the permissions of the template
                await this.replaceGrants(manager, row.id, [...template.permissions.entries()].map(([key, scope]) => ({ key, scope })));
                await eventBus.publish("organization.role_created", { organizationId, roleCode: code, level: template.level, basedOn: template.code, context });
            }
            const sets: string[] = [];
            const values: unknown[] = [];
            const { columns } = texts;
            if (columns.name !== undefined) { sets.push("name = ?"); values.push(columns.name); }
            if (columns.description !== undefined) { sets.push("description = ?"); values.push(columns.description); }
            if (columns.texts_key !== undefined) sets.push("texts_key = NULL");
            if (changes.level) { sets.push("level = ?"); values.push(input.level); }
            if (sets.length > 0) await manager.query(`UPDATE roles SET ${sets.join(", ")} WHERE id = ?`, [...values, row.id]);
            if (grants !== null) await this.replaceGrants(manager, row.id, grants);
            await bumpStamp(`roles:${organizationId}`, manager);
            await eventBus.publish("organization.role_updated", { organizationId, roleCode: code, changes, added, removed, context });
        });
        this.changed(organizationId);
        return this.get(actor, organizationId, code, language);
    }

    /** POST /organization_role/reset?code=: the copy of the company goes back to the template (its members keep the role). */
    async reset(actor: RoleActor, organizationId: string, code: string, context: EventContext, language: Language): Promise<CompanyRoleView> {
        this.assertEnabled();
        await withTransaction(async (manager) => {
            await this.lock(manager, organizationId);
            const row = await this.rowOf(manager, organizationId, code);
            if (row === null || !this.visible(actor, { code, level: Number(row.level) })) throw notFound();
            assertCanManageLevel(actor, Number(row.level));
            if (row.based_on === null) throw new OrganizationRuleError("not_customized", "This is a role of the company's own: delete it, there is no template to go back to");
            await manager.query("DELETE FROM role_permissions WHERE role_id = ?", [row.id]);
            await manager.query("DELETE FROM roles WHERE id = ?", [row.id]);
            await bumpStamp(`roles:${organizationId}`, manager);
            await eventBus.publish("organization.role_reset", { organizationId, roleCode: code, context });
        });
        this.changed(organizationId);
        return this.get(actor, organizationId, code, language);
    }

    /**
     * DELETE /organization_role/delete?code=: a role of the company's own that nobody has: no member, no invitation that can still be accepted
     * (an expired one holds nothing) and no agency that stays as a collaborator with it. The rule of the team access for the role goes with it,
     * so a new role with the same code never inherits the access to the clients.
     */
    async remove(actor: RoleActor, organizationId: string, code: string, context: EventContext): Promise<{ code: string }> {
        this.assertEnabled();
        await withTransaction(async (manager) => {
            await this.lock(manager, organizationId);
            const row = await this.rowOf(manager, organizationId, code);
            if (row === null || !this.visible(actor, { code, level: Number(row.level) })) throw notFound();
            assertCanManageLevel(actor, Number(row.level));
            if (row.based_on !== null) throw new OrganizationRuleError("not_customized", "This is the copy of a template: reset it (POST /organization_role/reset) to go back to the template");
            const [members] = await manager.query(
                "SELECT COUNT(*) AS n FROM organization_members WHERE organization_id = ? AND role_code = ? AND status <> 'removed' AND is_deleted = 0", [organizationId, code]);
            const [invitations] = await manager.query(
                "SELECT COUNT(*) AS n FROM organization_invitations WHERE organization_id = ? AND role_code = ? AND status = 'pending' AND expires_at > ? AND is_deleted = 0", [organizationId, code, new Date()]);
            const [collaborator] = await manager.query("SELECT COUNT(*) AS n FROM organizations WHERE id = ? AND collaborator_role = ?", [organizationId, code]);
            if (Number(members.n) + Number(invitations.n) + Number(collaborator.n) > 0) {
                throw new RoleRuleError("role_in_use", "Members, pending invitations or the agency that collaborates still have this role: give them another role first");
            }
            await manager.query("UPDATE organization_agency_rules SET is_deleted = 1, updated_by = ?, updated_date = ? WHERE agency_id = ? AND agency_role_code = ? AND is_deleted = 0",
                [actor.userId, new Date(), organizationId, code]);
            await manager.query("DELETE FROM role_permissions WHERE role_id = ?", [row.id]);
            await manager.query("DELETE FROM roles WHERE id = ?", [row.id]);
            await bumpStamp(`roles:${organizationId}`, manager);
            await eventBus.publish("organization.role_deleted", { organizationId, roleCode: code, context });
        });
        this.changed(organizationId);
        return { code };
    }
}

/** Whether [permissionKey] is the one that edits the roles of a company. */
export const ROLE_MANAGE_PERMISSION = ORGANIZATION_PERMISSIONS.ROLE_MANAGE;
