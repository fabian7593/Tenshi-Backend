import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { DataSource, Like } from 'typeorm';
import ConfigManager, { AppConfig } from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { withTransaction } from '@TenshiJS/persistance/Transaction';
import { frameworkDiff } from '../support/frameworkSchema';
import GenericRepository from '@TenshiJS/generics/Repository/GenericRepository';
import { defineModule, tenantEntityOf } from '@TenshiJS/modules/defineModule';
import { uploadsModule } from '@TenshiJS/builtin/uploads/UploadsModule';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { seedRolesAndPermissions } from '@TenshiJS/rbac/RbacSeeder';
import { RoleRuleError, assertKeepsAnActiveOwner, assertKeepsAnActiveSuperAdmin, assertKeepsOrganizationOwners } from '@TenshiJS/rbac/RoleGuard';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { TenantRequiredError, runWithTenant, withoutTenant } from '@TenshiJS/tenancy/TenantContext';
import { activeMembershipIn, activeMembershipsOf, loginOrganizationOf, touchMembership } from '@TenshiJS/tenancy/Memberships';
import {
    TO_MULTI_CONFIRMATION, TO_SINGLE_CONFIRMATION, TenancyMigrationError, migrateToMulti, migrateToSingle, planToMulti, planToSingle,
} from '@TenshiJS/tenancy/TenancyMigration';
import { adminRoleProblems } from '@TenshiJS/rbac/AdminRole';
import { REPAIR_ROLES_CONFIRMATION, planRepairRoles, repairRoles } from '@TenshiJS/tenancy/RoleRepair';
import { User } from '@TenshiJS/entity/User';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import UserSessionRepository from '@TenshiJS/builtin/auth/repositories/UserSessionRepository';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { TestTenantNote } from '../support/entities/TestTenantNote';
import { describeWithDb, newRunId, onMySql } from '../support/testEnv';
import { snapshotAdminRole } from '../support/rbac';

/*
    against MariaDB: the filter of the tenant entities in GenericRepository (every generic
    method keeps to the organization of the context and fails closed without one), the rule of the
    last owner with two changes at the same time, the memberships of a user, the sessions of an
    organization, and the move between single and multi-tenant. Only the rows of this run are removed.
*/

const config = ConfigManager.getInstance().getConfig();
const multiConfig = { ...config, TENANCY: { ...config.TENANCY, MODE: 'multi' } } as AppConfig;
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const OWNER = config.TENANCY.OWNER_ROLE;
const CLIENT = config.ROLES.CLIENT_ROLE;
const BACKUP_DIR = path.resolve(__dirname, `../../.tmp-test/tenancy-${run}`);
const emailOf = (who: string) => `${run}-${who}@example.com`;

moduleRegistry.register(defineModule({ name: 'test_tenant_notes', version: '1.0.0', description: 'test', tenantEntities: [TestTenantNote] }));

const SEEN_BY_MEMBERS = 'tenancy_probe.see';

// The move to multi also sees the uploads (their quota owner, owner_id, goes to the organization), without
// registering the whole module in this file
const withUploads = {
    tenantEntities: () => [...moduleRegistry.tenantEntities(),
        ...(uploadsModule.tenantEntities ?? []).map(item => ({ ...tenantEntityOf(item), declaredBy: 'uploads' }))],
    // And a module that gives its members a permission over the rows of the company (grantMembers)
    permissions: () => [...moduleRegistry.permissions(), {
        key: SEEN_BY_MEMBERS, module: 'test', scope: 'organization' as const, grantTo: ['admin' as const, 'owner' as const], grantMembers: true, declaredBy: 'uploads', tenant: true,
    }],
};

describeWithDb('integration: the tenant filter, the last owner and the move between single and multi-tenant', () => {
    let ds: DataSource;
    const notes = new GenericRepository(TestTenantNote);
    const users: Record<string, string> = {};
    const orgA = randomUUID();
    const orgB = randomUUID();
    const migrated: string[] = [];
    let restoreAdminRole: () => Promise<void> = async () => undefined;

    async function organization(id: string, name: string) {
        await ds.query("INSERT INTO organizations (id, name, status, created_by) VALUES (?, ?, 'active', NULL)", [id, name]);
    }
    async function member(organizationId: string, who: string, role: string) {
        await ds.query("INSERT INTO organization_members (organization_id, user_id, role_code, status) VALUES (?, ?, ?, 'active')",
            [organizationId, users[who], role]);
    }

    beforeAll(async () => {
        ds = await Database.getInstance([...applicationEntities(config), TestTenantNote]);
        setTenancyModeForTests('multi');
        // The move to multi-tenant changes the admin role: it is put back as it was at the end
        restoreAdminRole = await snapshotAdminRole();
        // The owner role of the multi-tenant mode (removed at the end when this run created it)
        await seedRolesAndPermissions(ds, multiConfig);
        for (const who of ['first', 'second', 'plain']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword('Valid#Pass1'),
                role_code: CLIENT, account_status: 'active', is_active_from_email: true,
            }));
            users[who] = String(user.id);
        }
        await organization(orgA, `${run} A`);
        await organization(orgB, `${run} B`);
    });

    afterAll(async () => {
        const organizations = [orgA, orgB, ...migrated];
        await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [organizations]);
        await ds.query('DELETE FROM organizations WHERE id IN (?)', [organizations]);
        await ds.query('DELETE FROM tenshi_test_tenant_notes WHERE code LIKE ?', [`${run}%`]);
        await ds.query('DELETE FROM uploads WHERE upload_id LIKE ?', [`${run}%`]);
        await ds.query('DELETE FROM user_sessions WHERE user_id IN (?)', [Object.values(users)]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.query('DELETE FROM audit_logs WHERE created_date >= ?', [startedAt]);
        const [ownerRole] = await ds.query('SELECT id FROM roles WHERE code = ? AND created_date >= ?', [OWNER, startedAt]);
        if (ownerRole) {
            await ds.query('DELETE FROM role_permissions WHERE role_id = ?', [ownerRole.id]);
            await ds.query('DELETE FROM roles WHERE id = ?', [ownerRole.id]);
        }
        await restoreAdminRole();
        fs.rmSync(BACKUP_DIR, { recursive: true, force: true });
        setTenancyModeForTests(null);
        await Database.closeConnection();
    });

    it('multi-tenant mode has the same schema: the migrations are the entities (nothing to change)', async () => {
        expect(await frameworkDiff(ds)).toEqual([]);
    });

    it('the seed of the multi-tenant mode creates the owner role with what the client can do and the organization permissions', async () => {
        const rows = await ds.query(
            'SELECT p.code FROM role_permissions rp INNER JOIN roles r ON r.id = rp.role_id INNER JOIN permissions p ON p.id = rp.permission_id WHERE r.code = ?', [OWNER]);
        const keys = rows.map((row: any) => row.code);
        expect(keys).toEqual(expect.arrayContaining(['organization.update', 'organization.member_manage', 'organization.invite', 'organization.create']));
        const [role] = await ds.query('SELECT level, system_key, is_org_assignable FROM roles WHERE code = ?', [OWNER]);
        expect(role).toEqual(expect.objectContaining({ level: 70, system_key: 'owner', is_org_assignable: 1 }));
        const marks = await ds.query("SELECT system_key, is_org_assignable FROM roles WHERE system_key IN ('client', 'admin', 'super_admin')");
        expect(Object.fromEntries(marks.map((row: any) => [row.system_key, Number(row.is_org_assignable)])))
            .toEqual({ client: 1, admin: 0, super_admin: 0 });
        // The roles admin and owner hold every permission of the client role (they give it)
        const [{ missing }] = await ds.query(
            "SELECT COUNT(*) AS missing FROM role_permissions c INNER JOIN roles rc ON rc.id = c.role_id AND rc.system_key = 'client' " +
            "INNER JOIN roles r ON r.system_key IN ('admin', 'owner') " +
            "LEFT JOIN role_permissions h ON h.role_id = r.id AND h.permission_id = c.permission_id WHERE h.role_id IS NULL");
        expect(Number(missing)).toBe(0);
    });

    it('GenericRepository keeps every query of a tenant entity in the organization of the context, and fails closed without one', async () => {
        const inA = <T>(work: () => Promise<T>) => runWithTenant(orgA, work);
        const a1 = await inA(() => notes.add({ code: `${run}-a1`, title: 'A one', tenant_id: orgB }));
        expect(a1.tenant_id).toBe(orgA);
        const many = await inA(() => notes.add([{ code: `${run}-a2`, title: 'A two' }, { code: `${run}-a3`, title: 'A three' }]));
        expect(many.map((note: any) => note.tenant_id)).toEqual([orgA, orgA]);
        const b1 = await runWithTenant(orgB, () => notes.add({ code: `${run}-b1`, title: 'B one' }));
        const mine = { where: { code: Like(`${run}%`) } };

        expect((await inA(() => notes.findAll(false, mine)))!.map((note: any) => note.code).sort()).toEqual([`${run}-a1`, `${run}-a2`, `${run}-a3`]);
        expect((await inA(() => notes.count(false, mine)))!.total).toBe(3);
        expect(await inA(() => notes.findById(b1.id, false))).toBeNull();
        expect((await inA(() => notes.findById(a1.id, true))).code).toBe(`${run}-a1`);
        expect(await inA(() => notes.findByCode(`${run}-b1`, false))).toBeNull();
        const either = await inA(() => notes.findByOptions(false, true, { where: [{ code: `${run}-a1` }, { code: `${run}-b1` }] }));
        expect(either.map((note: any) => note.code)).toEqual([`${run}-a1`]);

        expect(await inA(() => notes.update(b1.id, { title: 'taken' }, false))).toBeNull();
        const edited = await inA(() => notes.update(a1.id, { title: 'A edited', tenant_id: orgB }, true));
        expect(edited).toEqual(expect.objectContaining({ title: 'A edited', tenant_id: orgA }));
        expect(await inA(() => notes.logicalRemove(b1.id))).toBeNull();
        expect(await inA(() => notes.remove(b1.id))).toBeNull();
        expect(Number((await inA(() => notes.removeByOptions({ where: { code: `${run}-b1` } }))).affected ?? 0)).toBe(0);
        expect(() => runWithTenant(orgA, () => notes.createQueryBuilder('n'))).toThrow(/createQueryBuilder/);

        // Fail closed: no organization in the context
        await expect(notes.findAll(false, mine)).rejects.toBeInstanceOf(TenantRequiredError);
        await expect(runWithTenant(null, () => notes.count(false, mine))).rejects.toBeInstanceOf(TenantRequiredError);
        // The explicit escape (jobs, the super admin): every organization
        expect((await withoutTenant('integration test: every organization', () => notes.findAll(false, mine)))!.length).toBe(4);
        await expect(withoutTenant('  ', async () => 1)).rejects.toThrow(/reason/);
        // A shared entity needs no organization
        expect((await new GenericRepository(User).count(false, { where: { email: Like(`${run}-%`) } }))!.total).toBe(3);

        // Single mode: nothing of this runs
        setTenancyModeForTests('single');
        try {
            expect((await notes.findAll(false, mine))!.length).toBe(4);
        } finally {
            setTenancyModeForTests('multi');
        }
        expect(await inA(() => notes.remove(a1.id))).toEqual(expect.objectContaining({ code: `${run}-a1` }));
    });

    it('an organization never stays without an active owner: two removals at the same time leave one', async () => {
        await member(orgA, 'first', OWNER);
        await member(orgA, 'second', OWNER);
        const removeOwner = (who: string) => withTransaction(async (manager) => {
            await assertKeepsAnActiveOwner(manager, orgA, users[who], { active: false });
            await manager.query("UPDATE organization_members SET status = 'removed' WHERE organization_id = ? AND user_id = ?", [orgA, users[who]]);
        });
        const outcomes = await Promise.allSettled([removeOwner('first'), removeOwner('second')]);
        expect(outcomes.map(outcome => outcome.status).sort()).toEqual(['fulfilled', 'rejected']);
        const failure = outcomes.find(outcome => outcome.status === 'rejected') as PromiseRejectedResult;
        expect(failure.reason).toBeInstanceOf(RoleRuleError);
        expect(failure.reason.code).toBe('last_owner');

        const [{ remaining }] = await ds.query(
            "SELECT user_id AS remaining FROM organization_members WHERE organization_id = ? AND role_code = ? AND status = 'active'", [orgA, OWNER]);
        const who = remaining === users.first ? 'first' : 'second';
        await withTransaction(async (manager) => {
            await expect(assertKeepsAnActiveOwner(manager, orgA, users[who], { roleCode: CLIENT })).rejects.toThrow(/last active owner/);
            await assertKeepsAnActiveOwner(manager, orgA, users[who], { roleCode: OWNER });
            await assertKeepsAnActiveOwner(manager, orgA, users.plain, { active: false });
            await expect(assertKeepsOrganizationOwners(manager, users[who])).rejects.toBeInstanceOf(RoleRuleError);
            // The account itself cannot be suspended or deleted either (multi-tenant hook of rule 4)
            await expect(assertKeepsAnActiveSuperAdmin(manager, users[who], { active: false })).rejects.toThrow(/owner/);
        });
    });

    it('the memberships of a user, the sessions of an organization and the login report of an organization', async () => {
        await member(orgB, 'plain', CLIENT);
        expect((await activeMembershipsOf(users.plain)).map(item => item.id)).toEqual([orgB]);
        expect(await activeMembershipIn(users.plain, orgA)).toBeNull();
        expect(await activeMembershipIn(users.plain, orgB)).toEqual(expect.objectContaining({ id: orgB, roleCode: CLIENT, name: `${run} B` }));
        await touchMembership(users.plain, orgB);
        expect(await loginOrganizationOf(users.plain)).toEqual({ id: orgB, roleCode: CLIENT });
        expect(await loginOrganizationOf(`${run}-nobody`)).toBeNull();

        const sessions = new UserSessionRepository();
        const now = new Date();
        const later = new Date(now.getTime() + 3600_000);
        for (const [id, method, organizationId] of [[randomUUID(), 'password', orgB], [randomUUID(), 'switch', orgB], [randomUUID(), 'password', null]]) {
            await sessions.add({ id, user_id: users.plain, method, organization_id: organizationId, two_factor: false,
                started_at: now, last_activity_at: now, expires_at: later, ended_at: null });
        }
        const report = await sessions.loginReport(new Date(now.getTime() - 60_000), later, users.plain, 1, 10, orgB);
        expect(report.rows).toHaveLength(1);
        expect(report.rows[0].logins).toBe(1);
        const ended = await sessions.endAllInOrganization(orgB, users.plain, 'organization_removed', null);
        expect(ended).toHaveLength(2);
        expect(await sessions.endAllInOrganization(orgB, null, 'organization_closed', null)).toEqual([]);
    });

    it('single -> multi: refused with two organizations; with the confirmation and a backup it moves the data, and it can run again', async () => {
        expect((await planToMulti(ds, moduleRegistry)).problems.join(' ')).toMatch(/2 organizations|organizations already/);
        expect((await planToSingle(ds)).problems.join(' ')).toMatch(/organizations/);
        await expect(migrateToMulti(ds, moduleRegistry, multiConfig, { confirmation: TO_MULTI_CONFIRMATION, backupDir: BACKUP_DIR }))
            .rejects.toBeInstanceOf(TenancyMigrationError);

        // As a single-tenant database: no organization, a row without one
        await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [[orgA, orgB]]);
        await ds.query('DELETE FROM organizations WHERE id IN (?)', [[orgA, orgB]]);
        expect((await planToSingle(ds)).problems).toEqual([]);
        await withoutTenant('integration test: a row of before multi-tenant', () => notes.add({ code: `${run}-old`, title: 'Old', tenant_id: null }));
        // An upload of single mode: its quota belongs to its user
        await ds.query("INSERT INTO uploads (upload_id, storage_key, owner_id, user_id, file_name, size, expires_at) VALUES (?, 'k', ?, ?, 'f', 1, NOW())",
            [`${run}-up`, users.second, users.second]);

        await ds.query("INSERT IGNORE INTO permissions (code, module, is_scoped, scope) VALUES (?, 'test', 0, 'organization')", [SEEN_BY_MEMBERS]);
        const membersSeeIt = async () => (await ds.query("SELECT rp.scope FROM role_permissions rp INNER JOIN roles r ON r.id = rp.role_id AND r.system_key = 'client' " +
            'INNER JOIN permissions p ON p.id = rp.permission_id WHERE p.code = ?', [SEEN_BY_MEMBERS])).map((row: any) => row.scope);
        expect(await membersSeeIt()).toEqual([]);

        const plan = await planToMulti(ds, moduleRegistry, { ownerEmail: emailOf('first') });
        expect(plan.problems).toEqual([]);
        expect(plan.reuse).toBeNull();
        expect(plan.owner?.email).toBe(emailOf('first'));
        expect(plan.tenantTables.find(table => table.table === 'tenshi_test_tenant_notes')!.rowsWithoutOrganization).toBeGreaterThanOrEqual(1);
        expect((await planToMulti(ds, moduleRegistry, { ownerEmail: `${run}-nobody@example.com` })).problems.join(' ')).toMatch(/--owner/);

        await expect(migrateToMulti(ds, moduleRegistry, multiConfig, { confirmation: 'yes', backupDir: BACKUP_DIR, ownerEmail: emailOf('first') }))
            .rejects.toThrow(TO_MULTI_CONFIRMATION);
        const result = await migrateToMulti(ds, withUploads, multiConfig,
            { confirmation: TO_MULTI_CONFIRMATION, backupDir: BACKUP_DIR, ownerEmail: emailOf('first') });
        migrated.push(result.organizationId!);
        expect(result.organizationCreated).toBe(true);
        // Without --name: the default name
        expect((await ds.query('SELECT name FROM organizations WHERE id = ?', [result.organizationId]))[0].name).toBe('Default organization');
        expect(result.membershipsCreated).toBeGreaterThanOrEqual(3);
        // The billing records follow their owner (the details are in TenancyBilling.test.ts)
        expect(result.billing).toEqual(expect.objectContaining({ direction: 'to-organization', moved: expect.any(Array), skipped: expect.any(Array) }));
        const backup = fs.readFileSync(result.backupFile, 'utf8');
        // The other engines keep the rows only: their tables come from the migrations
        expect(backup).toMatch(onMySql() ? /CREATE TABLE `subscriptions`/ : /INSERT INTO ["[]roles["\]]/);
        expect(backup).toMatch(onMySql() ? /CREATE TABLE `tenshi_test_tenant_notes`/ : /INSERT INTO ["[]tenshi_test_tenant_notes["\]]/);

        const roles = await ds.query('SELECT user_id, role_code FROM organization_members WHERE organization_id = ? AND user_id IN (?)',
            [result.organizationId, Object.values(users)]);
        const roleOf = (who: string) => roles.find((row: any) => row.user_id === users[who])?.role_code;
        expect(roleOf('first')).toBe(OWNER);
        expect(roleOf('second')).toBe(CLIENT);
        const [old] = await ds.query('SELECT tenant_id FROM tenshi_test_tenant_notes WHERE code = ?', [`${run}-old`]);
        expect(old.tenant_id).toBe(result.organizationId);
        // The upload is the organization's, and so is its quota; who uploaded it stays
        expect((await ds.query('SELECT tenant_id, owner_id, user_id FROM uploads WHERE upload_id = ?', [`${run}-up`]))[0])
            .toEqual({ tenant_id: result.organizationId, owner_id: result.organizationId, user_id: users.second });

        // The members of the companies have it now. Taken from them and run again, it stays taken
        expect(await membersSeeIt()).toEqual(['all']);
        await ds.query('DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code = ?)', [SEEN_BY_MEMBERS]);

        // Again: the only organization is reused, nothing is missing any more
        const again = await migrateToMulti(ds, withUploads, multiConfig, { confirmation: TO_MULTI_CONFIRMATION, backupDir: BACKUP_DIR, ownerEmail: emailOf('first') });
        expect(again).toEqual(expect.objectContaining({ organizationId: result.organizationId, organizationCreated: false, membershipsCreated: 0 }));
        expect((await planToSingle(ds)).problems).toEqual([]);
        expect(await membersSeeIt()).toEqual([]);
        expect(again.adminRole).toEqual(expect.objectContaining({ mode: 'multi', roleChanged: false, grantsRemoved: 0 }));
    });

    //*************************************** */
    //   The admin role follows the mode
    //*************************************** */
    const admin = async () => (await ds.query("SELECT id, level, is_org_assignable FROM roles WHERE system_key = 'admin'"))[0];
    const adminGrants = async (area: 'platform' | 'organization'): Promise<string[]> => (await ds.query(
        'SELECT p.code FROM role_permissions rp INNER JOIN roles r ON r.id = rp.role_id AND r.system_key = \'admin\' ' +
        'INNER JOIN permissions p ON p.id = rp.permission_id WHERE p.scope = ?', [area])).map((row: any) => row.code as string);
    const ownerHolds = async (): Promise<string[]> => (await ds.query(
        'SELECT p.code FROM role_permissions rp INNER JOIN roles r ON r.id = rp.role_id AND r.system_key = \'owner\' ' +
        'INNER JOIN permissions p ON p.id = rp.permission_id')).map((row: any) => row.code as string);
    const clientHolds = async (): Promise<string[]> => (await ds.query(
        'SELECT p.code FROM role_permissions rp INNER JOIN roles r ON r.id = rp.role_id AND r.system_key = \'client\' ' +
        'INNER JOIN permissions p ON p.id = rp.permission_id')).map((row: any) => row.code as string);

    it('multi: the admin is the administrator of an organization (level 60, assignable, organization permissions and what the client has); the owner holds all of it', async () => {
        // The move of the test above already did it
        expect(await admin()).toEqual(expect.objectContaining({ level: 60, is_org_assignable: 1 }));
        const client = new Set<string>(await clientHolds());
        const platform = await adminGrants('platform');
        // Only the permissions of the client role (for its own rows) reach beyond the organization
        expect(platform.filter(key => !client.has(key))).toEqual([]);
        const held = new Set<string>(await adminGrants('organization'));
        for (const key of ['organization.update', 'organization.invite', 'organization.member_manage']) expect(held.has(key)).toBe(true);
        for (const key of ['organization.close', 'organization.transfer']) expect(held.has(key)).toBe(false);
        const owner = new Set<string>(await ownerHolds());
        for (const key of [...held, ...platform]) expect(owner.has(key)).toBe(true);
        expect(owner.has('organization.close') && owner.has('organization.transfer')).toBe(true);
        expect(await adminRoleProblems(ds.manager, 'multi')).toEqual([]);
        expect(await adminRoleProblems(ds.manager, 'single')).toEqual([]);
    });

    it('multi -> single: it needs its confirmation, gives the admin its single-mode shape back and the owner keeps its permissions', async () => {
        // Organizations of other tests are gone: there is only the default one of the move above
        await expect(migrateToSingle(ds, moduleRegistry, { confirmation: 'yes', backupDir: BACKUP_DIR })).rejects.toThrow(TO_SINGLE_CONFIRMATION);
        // The members have a permission over the rows of the company: without companies it would open the rows of everybody
        await ds.query("INSERT INTO role_permissions (role_id, permission_id, scope) SELECT r.id, p.id, 'all' FROM roles r INNER JOIN permissions p ON p.code = ? " +
            "WHERE r.system_key = 'client'", [SEEN_BY_MEMBERS]);
        const back = await migrateToSingle(ds, withUploads, { confirmation: TO_SINGLE_CONFIRMATION, backupDir: BACKUP_DIR });
        expect(back.result.mode).toBe('single');
        expect(await clientHolds()).not.toContain(SEEN_BY_MEMBERS);
        await ds.query('DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code = ?)', [SEEN_BY_MEMBERS]);
        await ds.query('DELETE FROM permissions WHERE code = ?', [SEEN_BY_MEMBERS]);
        expect(back.billing.direction).toBe('to-user');
        expect(fs.readFileSync(back.backupFile, 'utf8')).toContain('role_permissions');
        expect(await admin()).toEqual(expect.objectContaining({ level: 80, is_org_assignable: 0 }));
        expect(await adminGrants('platform')).toEqual(expect.arrayContaining(['user.get_all', 'audit.get_all']));
        expect(await adminRoleProblems(ds.manager, 'single')).toEqual([]);
        // Again: nothing to change
        expect((await migrateToSingle(ds, moduleRegistry, { confirmation: TO_SINGLE_CONFIRMATION, backupDir: BACKUP_DIR })).result)
            .toEqual({ mode: 'single', roleChanged: false, grantsRemoved: 0, grantsAdded: 0 });
    });

    it('repair-roles: a database that is already multi-tenant with the single-mode admin role gets the multi-tenant shape: confirmation, backup, audit, and it can run again', async () => {
        // After the move back the database has organizations and the admin of single mode: to-multi would stop here (it moves data), repair-roles is the way
        expect(await admin()).toEqual(expect.objectContaining({ level: 80, is_org_assignable: 0 }));
        expect(await planRepairRoles(ds)).toEqual([expect.stringContaining('level 80'), expect.stringContaining('permission(s) that reach the whole platform')]);
        // Without the written confirmation nothing changes and no backup is written
        await expect(repairRoles(ds, moduleRegistry, { confirmation: 'yes', backupDir: BACKUP_DIR })).rejects.toThrow(REPAIR_ROLES_CONFIRMATION);
        expect(await admin()).toEqual(expect.objectContaining({ level: 80 }));

        const fixed = await repairRoles(ds, moduleRegistry, { confirmation: REPAIR_ROLES_CONFIRMATION, backupDir: BACKUP_DIR });
        expect(fixed.result).toEqual(expect.objectContaining({ mode: 'multi', roleChanged: true }));
        expect(fixed.result!.grantsRemoved).toBeGreaterThan(0);
        const backup = fs.readFileSync(fixed.backupFile!, 'utf8');
        expect(backup).toContain('roles');
        expect(backup).toContain('role_permissions');
        expect(await admin()).toEqual(expect.objectContaining({ level: 60, is_org_assignable: 1 }));
        expect(await adminRoleProblems(ds.manager, 'multi')).toEqual([]);
        const audited = await ds.query("SELECT changes FROM audit_logs WHERE action = 'role.permissions_changed' AND created_date >= ?", [startedAt]);
        expect(audited.some((row: any) => String(row.changes).includes('tenancy:repair-roles'))).toBe(true);

        // Again: it is right, so it asks nothing, writes no backup and changes nothing
        expect(await repairRoles(ds, moduleRegistry, { confirmation: null, backupDir: BACKUP_DIR })).toEqual({ problems: [], backupFile: null, result: null });
    });

    it('multi -> single is refused while there are several organizations', async () => {
        const extra = randomUUID();
        await organization(extra, `${run} extra`);
        migrated.push(extra);
        await expect(migrateToSingle(ds, moduleRegistry, { confirmation: TO_SINGLE_CONFIRMATION, backupDir: BACKUP_DIR })).rejects.toBeInstanceOf(TenancyMigrationError);
    });
});
