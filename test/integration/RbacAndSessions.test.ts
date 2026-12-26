import { randomUUID } from 'crypto';
import { DataSource, Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { withTransaction } from '@TenshiJS/persistance/Transaction';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { defineModule } from '@TenshiJS/modules/defineModule';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { seedRolesAndPermissions } from '@TenshiJS/rbac/RbacSeeder';
import { PermissionService } from '@TenshiJS/rbac/PermissionService';
import { assertKeepsAnActiveSuperAdmin } from '@TenshiJS/rbac/RoleGuard';
import { bumpStamp, refreshStamps, stampOf } from '@TenshiJS/cache/VersionStamps';
import { clearTokenCacheForTests, isAccessTokenRevoked } from '@TenshiJS/utils/nodeCacheUtils';
import { recordAudit } from '@TenshiJS/audit/AuditRecorder';
import { purgeOldAuditLogs } from '@TenshiJS/audit/AuditRetention';
import { systemContext } from '@TenshiJS/events/EventContext';
import { clearSessionActivityForTests, touchSessionActivity } from '@TenshiJS/security/SessionActivity';
import UserSessionRepository from '@TenshiJS/builtin/auth/repositories/UserSessionRepository';
import { purgeOldSessions } from '@TenshiJS/builtin/auth/services/UserSessionService';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { signAccessToken } from '../support/http';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useAnalystRole } from '../support/rbac';
import { importRoles, rolesFromFile } from '@TenshiJS/rbac/RolesImport';

/*
    against MariaDB: the seed of the roles, the cache of the permissions between
    processes (stamp "permissions"), a session closed by another process (stamp "sessions"), the
    last super admin with two changes at once, the mandatory audit and the sessions.
*/

const run = newRunId();
const config = ConfigManager.getInstance().getConfig();
const SUPER = config.SERVER.SUPER_ADMIN_ROLE as string;
const ANALYST = 'd4218228-306b-4aba-a282-6702242c2107';
const DAY_MS = 24 * 60 * 60 * 1000;

describeWithDb('Roles, permissions and sessions in the database', () => {
    useAnalystRole();
    let ds: DataSource;
    const sessions = new UserSessionRepository();

    beforeAll(async () => {
        ds = await Database.getInstance(applicationEntities(config));
    });

    afterAll(async () => {
        await ds.query('DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code LIKE ?)', [`probe%.${run}`]);
        await ds.query('DELETE FROM permissions WHERE code LIKE ?', [`probe%.${run}`]);
        await ds.query('DELETE FROM user_sessions WHERE user_id LIKE ? OR id LIKE ?', [`${run}%`, `${run}%`]);
        await ds.getRepository(AuditLog).delete({ entity_id: Like(`${run}%`) });
        await ds.getRepository(AuditLog).delete({ actor_id: Like(`${run}%`) });
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await Database.closeConnection();
    });

    const roleRow = async (code: string) => (await ds.query('SELECT id, code, level, system_key, is_public, is_default FROM roles WHERE code = ?', [code]))[0];
    const grantsOf = async (code: string): Promise<string[]> => (await ds.query(
        'SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id JOIN roles r ON r.id = rp.role_id WHERE r.code = ?',
        [code])).map((row: any) => row.code);
    const newUser = (who: string, role: string) => ds.getRepository(User).save(Object.assign(new User(), {
        email: `${run}-${who}@example.com`, first_name: 'Ana', last_name: 'Ejemplo', password: 'not-a-real-hash',
        role_code: role, account_status: 'active', is_active_from_email: true,
    }));
    const openSession = (id: string, userId: string, startedAt: Date = new Date()) => sessions.add({
        id, user_id: userId, method: 'password', provider: null, two_factor: false, ip_address: '203.0.113.9', user_agent: 'jest', device: null,
        started_at: startedAt, last_activity_at: startedAt, expires_at: new Date(startedAt.getTime() + DAY_MS), ended_at: null, end_reason: null, ended_by: null,
    });

    it('the start seeded the system roles and the permissions of the modules; a second seed adds nothing', async () => {
        expect(await roleRow(SUPER)).toEqual(expect.objectContaining({ level: 100, system_key: 'super_admin' }));
        expect(await roleRow(config.ROLES.ADMIN_ROLE)).toEqual(expect.objectContaining({ level: 80, system_key: 'admin' }));
        expect(await roleRow('CUSTOMER')).toEqual(expect.objectContaining({ level: 10, system_key: 'client' }));
        expect(Number((await roleRow('CUSTOMER')).is_public)).toBe(1);

        const admin = await grantsOf(config.ROLES.ADMIN_ROLE);
        expect(admin).toEqual(expect.arrayContaining(['user.update', 'payment.update', 'audit.get_all', 'role.get_all', 'role.assign', 'session.revoke', 'ui.audit']));
        expect(admin).not.toContain('role.manage');
        expect(await grantsOf('CUSTOMER')).toEqual(expect.arrayContaining(['document.get_all', 'user_notification.update', 'ui.organizations']));
        // The super admin has every permission without rows (it can never lose one)
        expect(await grantsOf(SUPER)).toEqual([]);

        const again = await seedRolesAndPermissions(ds, config);
        expect(again).toEqual({ rolesCreated: [], permissionsCreated: [], grantsAdded: 0 });
    });

    it('a permission of a module installed later goes to the admin role, and a permission taken away is never given back', async () => {
        const key = `probe.${run}`;
        moduleRegistry.register(defineModule({ name: `rbacprobe${run}`, version: '1.0.0', description: 'x', permissions: [{ key, description: 'Probe' }] }));
        const first = await seedRolesAndPermissions(ds, config);
        expect(first.permissionsCreated).toEqual([key]);
        expect(first.grantsAdded).toBe(1);
        expect(await grantsOf(config.ROLES.ADMIN_ROLE)).toContain(key);

        // The administrator takes it away: the next start does not give it back
        const admin = await roleRow(config.ROLES.ADMIN_ROLE);
        await ds.query('DELETE FROM role_permissions WHERE role_id = ? AND permission_id = (SELECT id FROM permissions WHERE code = ?)', [admin.id, key]);
        expect(await seedRolesAndPermissions(ds, config)).toEqual({ rolesCreated: [], permissionsCreated: [], grantsAdded: 0 });
        expect(await grantsOf(config.ROLES.ADMIN_ROLE)).not.toContain(key);

        // The description a module declares is kept up to date
        await ds.query("UPDATE permissions SET description = 'old text' WHERE code = ?", [key]);
        await seedRolesAndPermissions(ds, config);
        expect((await ds.query('SELECT description FROM permissions WHERE code = ?', [key]))[0].description).toBe('Probe');
    });

    it('the seed never creates a second system role', async () => {
        const previousClient = config.ROLES.CLIENT_ROLE;
        try {
            // The configuration names another client role: the client role already exists, nothing is created
            config.ROLES.CLIENT_ROLE = `${run}-otherclient`;
            expect((await seedRolesAndPermissions(ds, config)).rolesCreated).toEqual([]);
            expect(await roleRow(`${run}-otherclient`)).toBeUndefined();
        } finally {
            config.ROLES.CLIENT_ROLE = previousClient;
        }
    });

    it('roles:import adds the roles and permissions of a 1.x roles.json once, never removes, and a second run adds nothing', async () => {
        const code = `${run}-imported`;
        const module = `imp${run}`.toUpperCase();
        const file = rolesFromFile({
            roles: [
                { code, name: 'Imported', description: 'From a 1.x file', is_public: true,
                  modules: [{ name: 'DOCUMENT', function_list: ['GET_ALL'] }, { name: module, function_list: ['GO'] }, { name: 'EMPTY', function_list: null }],
                  screens: [{ name: `HOME${run}`.toUpperCase(), function_list: [] }] },
                // A role that already exists keeps what it has (its grants are only completed); the super admin gets no rows
                { code: config.ROLES.CLIENT_ROLE, name: 'Renamed in the file', modules: [{ name: 'DOCUMENT', function_list: ['GET_ALL'] }], screens: [] },
                { code: SUPER, name: 'Super', modules: [{ name: 'DOCUMENT', function_list: ['GET_ALL'] }], screens: [] },
            ],
        });
        const clientBefore = await roleRow(config.ROLES.CLIENT_ROLE);
        const clientGrants = await grantsOf(config.ROLES.CLIENT_ROLE);
        try {
            // A dry run changes nothing
            const plan = await importRoles(ds, file, false);
            expect(plan.rolesCreated).toEqual([code]);
            expect(plan.rolesFound).toEqual([config.ROLES.CLIENT_ROLE, SUPER]);
            expect(await roleRow(code)).toBeUndefined();

            const first = await importRoles(ds, file, true);
            expect(first.rolesCreated).toEqual([code]);
            expect(first.permissionsCreated.sort()).toEqual([`${module.toLowerCase()}.go`, `ui.home${run}`].sort());
            expect(await roleRow(code)).toEqual(expect.objectContaining({ level: 50, system_key: null }));
            expect(Number((await roleRow(code)).is_public)).toBe(1);
            expect((await grantsOf(code)).sort()).toEqual(['document.get_all', `${module.toLowerCase()}.go`, `ui.home${run}`].sort());
            // The role that existed was not changed, and the super admin has no rows
            expect(await roleRow(config.ROLES.CLIENT_ROLE)).toEqual(clientBefore);
            expect(await grantsOf(config.ROLES.CLIENT_ROLE)).toEqual(clientGrants);
            expect(await grantsOf(SUPER)).toEqual([]);
            expect(first.grantsAdded).toBe(3);

            // The permission service of another process sees it (the stamp moved)
            const otherProcess = new PermissionService();
            expect((await otherProcess.check(code, 'document.get_all')).allowed).toBe(true);

            // Again: idempotent. A permission an administrator took away is added back only by running it again on purpose
            expect(await importRoles(ds, file, true)).toEqual({
                rolesCreated: [], rolesFound: [code, config.ROLES.CLIENT_ROLE, SUPER], permissionsCreated: [], grantsAdded: 0,
            });
        } finally {
            await ds.query('DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE code = ?)', [code]);
            await ds.query('DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE module = ? AND code IN (?, ?))',
                ['imported', `${module.toLowerCase()}.go`, `ui.home${run}`]);
            await ds.query("DELETE FROM permissions WHERE module = 'imported' AND code IN (?, ?)", [`${module.toLowerCase()}.go`, `ui.home${run}`]);
            await ds.query('DELETE FROM roles WHERE code = ?', [code]);
            await bumpStamp('permissions');
        }
    });

    it('roles:import refuses a file that is not a roles.json before touching anything', () => {
        expect(() => rolesFromFile({})).toThrow('it has no "roles" list');
        expect(() => rolesFromFile({ roles: [{ modules: [] }] })).toThrow('roles[0] has no code');
        expect(() => rolesFromFile({ roles: [{ code: 'X' }] })).toThrow(/has no "modules" list/);
        expect(() => rolesFromFile({ roles: [{ code: 'X', modules: [{ name: 'A', function_list: 'GET_ALL' }] }] })).toThrow(/function_list/);
        expect(() => rolesFromFile({ roles: [{ code: 'X', modules: [] }, { code: 'X', modules: [] }] })).toThrow(/written twice/);
        // A name that is not a valid permission key is left out
        expect(rolesFromFile({ roles: [{ code: 'X', modules: [{ name: 'BAD NAME', function_list: ['X'] }, { name: 'DOC', function_list: ['GET_ALL'] }] }] })[0].permissions).toEqual(['doc.get_all']);
    });

    it('the cache of the permissions: another process sees a change when the stamp "permissions" moves', async () => {
        const key = `probe2.${run}`;
        const previous = config.ROLES.CACHE_CHECK_SECONDS;
        config.ROLES.CACHE_CHECK_SECONDS = 0;
        try {
            const otherProcess = new PermissionService();
            expect(await otherProcess.check(ANALYST, key)).toEqual({ allowed: false, scope: null });

            await ds.query("INSERT INTO permissions (code, module, description, is_scoped) VALUES (?, 'test', 'probe', 1)", [key]);
            const analyst = await roleRow(ANALYST);
            await ds.query("INSERT INTO role_permissions (role_id, permission_id, scope) SELECT ?, id, 'own' FROM permissions WHERE code = ?", [analyst.id, key]);
            // Without the stamp it keeps what it loaded
            expect((await otherProcess.check(ANALYST, key)).allowed).toBe(false);

            const before = stampOf('permissions');
            await bumpStamp('permissions');
            await refreshStamps();
            expect(stampOf('permissions')).toBe(before + 1);
            expect(await otherProcess.check(ANALYST, key)).toEqual({ allowed: true, scope: 'own' });
            expect((await otherProcess.catalog()).find(permission => permission.key === key)).toEqual(expect.objectContaining({ scoped: true }));

            // With a check every 60 s the cache is kept between checks (one query per minute at most)
            config.ROLES.CACHE_CHECK_SECONDS = 60;
            await ds.query('DELETE FROM role_permissions WHERE role_id = ? AND permission_id = (SELECT id FROM permissions WHERE code = ?)', [analyst.id, key]);
            await bumpStamp('permissions');
            expect((await otherProcess.check(ANALYST, key)).allowed).toBe(true);
            otherProcess.invalidate();
            expect((await otherProcess.check(ANALYST, key)).allowed).toBe(false);
        } finally {
            config.ROLES.CACHE_CHECK_SECONDS = previous;
        }
    });

    it('the roles of a company follow their own stamp "roles:<id>": another process sees that company change, the others keep their memory', async () => {
        const key = `probe3.${run}`;
        const code = `${run}-company-role`;
        const [companyA, companyB] = [randomUUID(), randomUUID()];
        const previous = config.ROLES.CACHE_CHECK_SECONDS;
        // Every check compares the stamps (the slowest case for the cache: still no new read while nothing moved)
        config.ROLES.CACHE_CHECK_SECONDS = 0;
        try {
            const otherProcess = new PermissionService();
            expect(await otherProcess.organizationRoles(companyA)).toEqual([]);
            expect(await otherProcess.organizationRoles(companyB)).toEqual([]);

            // Another process writes a role of each company (with a permission of scope "own"), but moves only the stamp of A
            await ds.query("INSERT INTO permissions (code, module, description, is_scoped, scope) VALUES (?, 'test', 'probe', 1, 'organization')", [key]);
            for (const company of [companyA, companyB]) {
                const made: any = await ds.query(
                    'INSERT INTO roles (code, name, level, is_org_assignable, org_editable, organization_id) VALUES (?, ?, 30, 1, 0, ?)', [code, 'Company role', company]);
                await ds.query("INSERT INTO role_permissions (role_id, permission_id, scope) SELECT ?, id, 'own' FROM permissions WHERE code = ?", [made.insertId, key]);
            }
            expect(await otherProcess.organizationRoles(companyA)).toEqual([]);
            await bumpStamp(`roles:${companyA}`);
            await refreshStamps();

            const [role] = await otherProcess.organizationRoles(companyA);
            expect(role).toEqual(expect.objectContaining({ code, level: 30, organizationId: companyA, basedOn: null, description: null, isOrgAssignable: true }));
            expect([...role.permissions.entries()]).toEqual([[key, 'own']]);
            // B's stamp did not move: it keeps what it loaded, even with a check on every call
            expect(await otherProcess.organizationRoles(companyB)).toEqual([]);
            // A change of the platform (stamp "permissions") reloads every company
            await bumpStamp('permissions');
            await refreshStamps();
            expect((await otherProcess.organizationRoles(companyB)).map(row => row.code)).toEqual([code]);
        } finally {
            config.ROLES.CACHE_CHECK_SECONDS = previous;
            await ds.query('DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE organization_id IN (?, ?))', [companyA, companyB]);
            await ds.query('DELETE FROM roles WHERE organization_id IN (?, ?)', [companyA, companyB]);
            await ds.query('DELETE FROM tenshi_cache_versions WHERE name IN (?, ?)', [`roles:${companyA}`, `roles:${companyB}`]);
        }
    });

    it('a session closed by another process stops its token at once in this one (stamp "sessions")', async () => {
        const user = await newUser('cluster', 'CUSTOMER');
        const [s1, s2] = [`${run}-s1`, `${run}-s2`].map(id => id.padEnd(36, '0').slice(0, 36));
        await openSession(s1, String(user.id));
        await openSession(s2, String(user.id));
        const iat = Math.floor(Date.now() / 1000);
        const token1 = signAccessToken({ id: user.id, sid: s1 } as any);
        const token2 = signAccessToken({ id: user.id, sid: s2 } as any);

        clearTokenCacheForTests();
        expect(await isAccessTokenRevoked(token1, user.id, iat, s1)).toBe(false);
        expect(await isAccessTokenRevoked(token1, user.id, iat, s1)).toBe(false);

        // Another process closes the session: without the stamp, this one would wait JWT.REVOCATION_CACHE_SECONDS
        await ds.query('UPDATE user_sessions SET ended_at = ?, end_reason = ? WHERE id = ?', [new Date(), 'revoked_by_admin', s1]);
        expect(await isAccessTokenRevoked(token1, user.id, iat, s1)).toBe(false);
        // ...with the stamp (what every revocation does), at once
        await ds.query("UPDATE tenshi_cache_versions SET version = version + 1 WHERE name = 'sessions'");
        expect(await isAccessTokenRevoked(token1, user.id, iat, s1)).toBe(true);
        expect(await isAccessTokenRevoked(token2, user.id, iat, s2)).toBe(false);
        // A token whose session row does not exist is refused
        expect(await isAccessTokenRevoked(signAccessToken({ id: user.id, sid: 'missing' } as any), user.id, iat, `${run}-missing`)).toBe(true);
        clearTokenCacheForTests();
    });

    it('the last super admin: two demotions at the same time leave one (the rows of the super admins are locked)', async () => {
        const previous = config.SERVER.SUPER_ADMIN_ROLE;
        config.SERVER.SUPER_ADMIN_ROLE = `${run}-super`;
        try {
            const a = await newUser('super-a', `${run}-super`);
            const b = await newUser('super-b', `${run}-super`);
            const demote = (user: User) => withTransaction(async (manager) => {
                await assertKeepsAnActiveSuperAdmin(manager, user.id, { roleCode: 'CUSTOMER' });
                await new Promise(resolve => setTimeout(resolve, 200));
                await manager.query('UPDATE users SET role_code = ? WHERE id = ?', ['CUSTOMER', user.id]);
            });
            const results = await Promise.allSettled([demote(a), demote(b)]);
            expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
            const refused = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
            expect(refused.reason.code).toBe('last_super_admin');
            const [{ left }] = await ds.query('SELECT COUNT(*) AS `left` FROM users WHERE role_code = ?', [`${run}-super`]);
            expect(Number(left)).toBe(1);
        } finally {
            config.SERVER.SUPER_ADMIN_ROLE = previous;
        }
    });

    it('with AUDIT.ENABLED=false the security events are still written (marked), and they are kept longer', async () => {
        const context = { ...systemContext(), actorId: `${run}-actor` };
        config.AUDIT.ENABLED = false;
        try {
            await recordAudit({ action: 'user.logged_in', entityId: `${run}-sec`, context });
            await recordAudit({ action: 'entity.created', entityId: `${run}-ord`, context });
        } finally {
            config.AUDIT.ENABLED = true;
        }
        const security = await ds.getRepository(AuditLog).find({ where: { entity_id: `${run}-sec` } });
        expect(security).toHaveLength(1);
        expect(Number(security[0].is_security)).toBe(1);
        expect(await ds.getRepository(AuditLog).count({ where: { entity_id: `${run}-ord` } })).toBe(0);

        const at = (days: number) => new Date(Date.now() - days * DAY_MS);
        await ds.getRepository(AuditLog).insert({ action: 'user.logged_in', actor_id: `${run}-s400`, is_security: true, created_date: at(400) });
        await ds.getRepository(AuditLog).insert({ action: 'user.logged_in', actor_id: `${run}-s800`, is_security: true, created_date: at(800) });
        await ds.getRepository(AuditLog).insert({ action: 'entity.created', actor_id: `${run}-o400`, created_date: at(400) });
        const previous = { ...config.AUDIT };
        config.AUDIT.RETENTION_DAYS = 365;
        config.AUDIT.SECURITY_RETENTION_DAYS = 730;
        try {
            expect(await purgeOldAuditLogs()).toBeGreaterThanOrEqual(2);
        } finally {
            Object.assign(config.AUDIT, previous);
        }
        const left = (await ds.getRepository(AuditLog).find({ where: { actor_id: Like(`${run}-%`) } })).map(row => row.actor_id);
        expect(left).toContain(`${run}-s400`);
        expect(left).not.toContain(`${run}-s800`);
        expect(left).not.toContain(`${run}-o400`);
    });

    it('the sessions: open, end one or all, the login report by day, the activity written at most every few seconds, and the retention', async () => {
        const user = await newUser('report', 'CUSTOMER');
        const userId = String(user.id);
        const id = (n: number) => `${run}-r${n}`.padEnd(36, '0').slice(0, 36);
        const morning = new Date(2026, 0, 5, 8, 0, 0);
        const evening = new Date(2026, 0, 5, 17, 0, 0);
        await openSession(id(1), userId, morning);
        await openSession(id(2), userId, evening);
        await openSession(id(3), userId, new Date(2026, 0, 6, 9, 0, 0));
        await ds.query('UPDATE user_sessions SET ended_at = ? WHERE id = ?', [new Date(2026, 0, 5, 8, 30, 0), id(1)]);
        await ds.query('UPDATE user_sessions SET last_activity_at = ? WHERE id = ?', [new Date(2026, 0, 5, 17, 10, 0), id(2)]);

        const report = await sessions.loginReport(new Date(2026, 0, 5), new Date(2026, 0, 7), userId, 1, 10);
        expect(report.total).toBe(2);
        expect(report.rows[0]).toEqual(expect.objectContaining({ user_id: userId, day: '2026-01-05', logins: 2, session_seconds: 1800 + 600 }));
        expect(new Date(report.rows[0].first_login).getTime()).toBe(morning.getTime());
        expect(new Date(report.rows[0].last_login).getTime()).toBe(evening.getTime());
        expect(report.rows[1]).toEqual(expect.objectContaining({ day: '2026-01-06', logins: 1 }));
        const firstPage = await sessions.loginReport(new Date(2026, 0, 5), new Date(2026, 0, 7), null, 1, 1);
        expect(firstPage.rows).toHaveLength(1);
        expect(firstPage.total).toBeGreaterThanOrEqual(2);

        // Open sessions, the one of a user, ending one and all
        const now = new Date();
        await openSession(id(4), userId, now);
        await openSession(id(5), userId, now);
        expect(await sessions.isOpen(id(4), userId)).toBe(true);
        expect(await sessions.findOfUser(id(4), 'another-user')).toBeNull();
        expect(await sessions.endOne(id(4), 'revoked_by_user', userId)).toBe(true);
        expect(await sessions.endOne(id(4), 'revoked_by_user', userId)).toBe(false);
        expect(await sessions.isOpen(id(4), userId)).toBe(false);
        expect((await sessions.listOf(userId, 1, 2)).total).toBe(5);

        // The activity: written once, then not again for SESSIONS.ACTIVITY_WRITE_SECONDS
        clearSessionActivityForTests();
        expect(touchSessionActivity(id(5), new Date(now.getTime() + 60_000))).toBe(true);
        expect(touchSessionActivity(id(5))).toBe(false);
        let written = false;
        for (let attempt = 0; attempt < 20 && !written; attempt++) {
            const [row] = await ds.query('SELECT last_activity_at FROM user_sessions WHERE id = ?', [id(5)]);
            written = new Date(row.last_activity_at).getTime() > now.getTime() + 30_000;
            if (!written) await new Promise(resolve => setTimeout(resolve, 50));
        }
        expect(written).toBe(true);

        expect((await sessions.endAllOf(userId, 'logout_all', userId)).sort()).toEqual([id(2), id(3), id(5)].sort());
        expect(await sessions.endAllOf(userId, 'logout_all', userId)).toEqual([]);

        // Retention: the sessions over for more than SESSIONS.RETENTION_DAYS go away
        await openSession(id(6), userId, new Date(Date.now() - 400 * DAY_MS));
        const previous = config.SESSIONS.RETENTION_DAYS;
        try {
            config.SESSIONS.RETENTION_DAYS = 0;
            expect(await purgeOldSessions()).toBe(0);
            config.SESSIONS.RETENTION_DAYS = 180;
            expect(await purgeOldSessions()).toBeGreaterThanOrEqual(4);
        } finally {
            config.SESSIONS.RETENTION_DAYS = previous;
        }
        expect(await ds.query('SELECT id FROM user_sessions WHERE id IN (?)', [[id(1), id(6)]])).toEqual([]);
        expect((await ds.query('SELECT id FROM user_sessions WHERE id = ?', [id(5)]))).toHaveLength(1);
    });
});
