import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { DataSource, Like } from 'typeorm';
import ConfigManager, { AppConfig } from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { defineModule } from '@TenshiJS/modules/defineModule';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { ragModule } from '@TenshiJS/builtin/rag/RagModule';
import { aiModule } from '@TenshiJS/builtin/ai/AIModule';
import { uploadsModule } from '@TenshiJS/builtin/uploads/UploadsModule';
import { embeddingsModule } from '@TenshiJS/builtin/embeddings/EmbeddingsModule';
import { seedRolesAndPermissions } from '@TenshiJS/rbac/RbacSeeder';
import { getSuperAdminRole } from '@TenshiJS/rbac/SuperAdmin';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { TO_MULTI_CONFIRMATION, TenancyMigrationError, migrateToMulti, planToMulti } from '@TenshiJS/tenancy/TenancyMigration';
import { organizationNameOf } from '@TenshiJS/tenancy/PerUserMove';
import { User } from '@TenshiJS/entity/User';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { TestTenantNote } from '../support/entities/TestTenantNote';
import { describeWithDb, newRunId } from '../support/testEnv';
import { snapshotAdminRole } from '../support/rbac';

/*
    against MariaDB: `tenancy:to-multi --strategy=per-user` (every account that is not the super admin gets an organization
    of its own, with its billing records and its rows, found by the declaration ownedBy of the modules) and the plan that
    stops it when a table does not say whose its rows are. The move changes the whole database (it is a dedicated test
    one): what the run created is removed at the end.
*/

const config = ConfigManager.getInstance().getConfig();
// Their tables are used below: without this the test only passed when another one had made them before
for (const name of ['credits', 'ai', 'uploads', 'rag', 'vector', 'embeddings']) config.MODULES[name] = true;
const multiConfig = { ...config, TENANCY: { ...config.TENANCY, MODE: 'multi' } } as AppConfig;
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const OWNER = config.TENANCY.OWNER_ROLE;
const CLIENT = config.ROLES.CLIENT_ROLE;
const BACKUP_DIR = path.resolve(__dirname, `../../.tmp-test/per-user-${run}`);
const emailOf = (who: string) => `${run}-${who}@example.com`;

// The built-in modules say whose their rows are; the test table says it with user_id
moduleRegistry.register(
    defineModule({ name: 'test_per_user_notes', version: '1.0.0', description: 'test',
        tenantEntities: [{ entity: TestTenantNote, ownedBy: { userColumn: 'user_id' } }] }),
    ragModule, aiModule, uploadsModule, embeddingsModule);

describeWithDb('integration: tenancy:to-multi --strategy=per-user', () => {
    let ds: DataSource;
    const users: Record<string, string> = {};
    let restoreAdminRole: () => Promise<void> = async () => undefined;
    // 3.1.8: the move gives the document of the RAG a new space and key, and its chunk and vector a new scope: removed by id
    const rag = { documents: [] as number[], chunks: [] as number[] };
    const idsBefore = new Set<string>();

    const count = async (sql: string, params: unknown[] = []) => Number((await ds.query(sql, params))[0].total);

    beforeAll(async () => {
        ds = await Database.getInstance([...applicationEntities(config), TestTenantNote]);
        setTenancyModeForTests('multi');
        restoreAdminRole = await snapshotAdminRole();
        await seedRolesAndPermissions(ds, multiConfig);
        for (const row of await ds.query('SELECT id FROM organizations')) idsBefore.add(String(row.id));
        const make = async (who: string, extra: Record<string, unknown>) => {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword('Valid#Pass1'),
                role_code: CLIENT, account_status: 'active', is_active_from_email: true, ...extra,
            }));
            users[who] = String(user.id);
        };
        await make('super', { role_code: getSuperAdminRole() ?? CLIENT });
        await make('ana', {});
        await make('plain', { first_name: '', last_name: '' });
        await make('pending', { account_status: 'pending', is_active_from_email: false });
        await make('gone', { is_deleted: true });
    });

    afterAll(async () => {
        const created: string[] = (await ds.query('SELECT id FROM organizations WHERE created_date >= ?', [startedAt])).map((row: any) => String(row.id));
        const mine = Object.values(users);
        if (created.length > 0) {
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [created]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [created]);
        }
        await ds.query('DELETE FROM tenshi_test_tenant_notes WHERE code LIKE ?', [`${run}%`]);
        await ds.query('DELETE FROM embedding_vectors WHERE source_id LIKE ?', [`${run}%`]);
        if (rag.chunks.length > 0) {
            await ds.query("DELETE FROM embedding_vectors WHERE source = 'rag_chunk' AND source_id IN (?)", [rag.chunks.map(String)]);
            await ds.query('DELETE FROM rag_chunks WHERE id IN (?)', [rag.chunks]);
        }
        if (rag.documents.length > 0) {
            await ds.query('DELETE FROM rag_document_versions WHERE document_id IN (?)', [rag.documents]);
            await ds.query('DELETE FROM rag_documents WHERE id IN (?)', [rag.documents]);
        }
        await ds.query('DELETE FROM uploads WHERE upload_id LIKE ?', [`${run}%`]);
        await ds.query('DELETE FROM ai_conversations WHERE title LIKE ?', [`${run}%`]);
        await ds.query('DELETE FROM subscriptions WHERE user_id IN (?)', [mine]);
        await ds.query('DELETE FROM credit_ledger WHERE wallet_id IN (SELECT id FROM credit_wallets WHERE owner_id IN (?))', [[...mine, ...created]]);
        await ds.query('DELETE FROM credit_wallets WHERE owner_id IN (?)', [[...mine, ...created]]);
        await ds.query('DELETE FROM user_sessions WHERE user_id IN (?)', [mine]);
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

    it('the name of an organization: first and last name, else the part of the email before the @, at most 150 characters', () => {
        expect(organizationNameOf({ first_name: 'Ana', last_name: 'Pérez', email: 'a@b.c' })).toBe('Ana Pérez');
        expect(organizationNameOf({ first_name: '', last_name: '', email: 'maria.lopez@example.com' })).toBe('maria.lopez');
        expect(organizationNameOf({ first_name: ' Solo ', last_name: null, email: 'x@y.z' })).toBe('Solo');
        expect(organizationNameOf({ first_name: 'x'.repeat(300), last_name: '', email: 'x@y.z' })).toHaveLength(150);
    });

    it('a table with rows without organization whose module does not say whose they are stops the plan and the move', async () => {
        await ds.query("INSERT INTO tenshi_test_tenant_notes (code, title, tenant_id, user_id) VALUES (?, 'x', NULL, ?)", [`${run}-n0`, users.ana]);
        const undeclared = { tenantEntities: () => [{ entity: TestTenantNote, column: 'tenant_id', declaredBy: 'test' }] };
        const plan = await planToMulti(ds, undeclared as any, { strategy: 'per-user' });
        expect(plan.problems.join(' ')).toMatch(/tenshi_test_tenant_notes has \d+ row\(s\) without an organization and its module does not say whose.*--strategy=shared/);
        await expect(migrateToMulti(ds, { ...undeclared, permissions: () => [] } as any, multiConfig,
            { confirmation: TO_MULTI_CONFIRMATION, backupDir: BACKUP_DIR, strategy: 'per-user' })).rejects.toBeInstanceOf(TenancyMigrationError);
        expect(await count('SELECT COUNT(*) AS total FROM organizations WHERE created_date >= ?', [startedAt])).toBe(0);
        // --owner and --name are for shared
        expect((await planToMulti(ds, moduleRegistry, { strategy: 'per-user', ownerEmail: emailOf('ana') })).problems.join(' ')).toMatch(/only for --strategy=shared/);
        await ds.query('DELETE FROM tenshi_test_tenant_notes WHERE code = ?', [`${run}-n0`]);
    });

    it('one organization per account (not the super admin, not a deleted one), with its rows, its billing and its name; it can run again', async () => {
        const noteOf = (who: string | null, code: string) => ds.query(
            "INSERT INTO tenshi_test_tenant_notes (code, title, tenant_id, user_id) VALUES (?, 'x', NULL, ?)", [`${run}-${code}`, who ? users[who] : null]);
        await noteOf('ana', 'a1');
        await noteOf('ana', 'a2');
        await noteOf('plain', 'p1');
        await noteOf('gone', 'g1');
        await noteOf('super', 's1');
        await noteOf(null, 'nobody');
        // RAG: the chunk follows its document, the vector follows its chunk (only the vectors of the RAG)
        const doc = await ds.query("INSERT INTO rag_documents (document_key, user_id, source, content, content_hash) VALUES (?, ?, 'test', 'c', 'h')", [`${run}-doc`, users.ana]);
        const chunk = await ds.query("INSERT INTO rag_chunks (document_id, scope_key, content) VALUES (?, ?, 'c')", [doc.insertId, `${run}-scope`]);
        rag.documents.push(Number(doc.insertId));
        rag.chunks.push(Number(chunk.insertId));
        await ds.query("INSERT INTO embedding_vectors (source, source_id, scope_key, model, dimensions, embedding) VALUES ('rag_chunk', ?, ?, 'fake', 1, 'x')", [String(chunk.insertId), `${run}-s`]);
        await ds.query("INSERT INTO embedding_vectors (source, source_id, scope_key, model, dimensions, embedding) VALUES ('other', ?, ?, 'fake', 1, 'x')", [`${run}-other`, `${run}-s`]);
        // Uploads: owner_id is the owner of the quota (the user now, the organization after)
        await ds.query("INSERT INTO uploads (upload_id, storage_key, owner_id, user_id, file_name, size, expires_at) VALUES (?, 'k', ?, ?, 'f', 1, NOW())", [`${run}-up`, users.plain, users.plain]);
        await ds.query("INSERT INTO ai_conversations (id, user_id, title, profile) VALUES (?, ?, ?, 'p')", [randomUUID(), users.ana, `${run}-conv`]);
        // Billing: a subscription and a wallet of the account
        await ds.query("INSERT INTO subscriptions (user_id, plan_code, status, current_owner, tenant_id, current_period_start, current_period_end) VALUES (?, 'pro', 'active', ?, NULL, NOW(), DATE_ADD(NOW(), INTERVAL 30 DAY))", [users.ana, users.ana]);
        await ds.query("INSERT INTO credit_wallets (owner_type, owner_id, balance) VALUES ('user', ?, 50)", [users.ana]);

        const plan = await planToMulti(ds, moduleRegistry, { strategy: 'per-user' });
        expect(plan.problems).toEqual([]);
        expect(plan.owner).toBeNull();
        expect(plan.accountsWithoutMembership).toBeGreaterThanOrEqual(3);
        const notes = plan.perUser.find(table => table.table === 'tenshi_test_tenant_notes')!;
        expect(notes).toEqual(expect.objectContaining({ rowsToFill: 3, rowsLeftOut: 3, handledBy: 'rows' }));
        expect(plan.perUser.find(table => table.table === 'subscriptions')!.handledBy).toBe('billing');

        const result = await migrateToMulti(ds, moduleRegistry, multiConfig,
            { confirmation: TO_MULTI_CONFIRMATION, backupDir: BACKUP_DIR, strategy: 'per-user' });
        expect(result.strategy).toBe('per-user');
        expect(result.organizationId).toBeNull();
        expect(result.organizationsCreated).toBeGreaterThanOrEqual(3);
        expect(result.membershipsCreated).toBe(result.organizationsCreated);
        expect(fs.readFileSync(result.backupFile, 'utf8')).toContain('CREATE TABLE `rag_chunks`');

        const orgOf = async (who: string) => {
            const rows = await ds.query("SELECT o.id, o.name, o.created_by, m.role_code, m.status FROM organization_members m INNER JOIN organizations o ON o.id = m.organization_id WHERE m.user_id = ?", [users[who]]);
            return rows;
        };
        const ana = await orgOf('ana');
        expect(ana).toHaveLength(1);
        expect(ana[0]).toEqual(expect.objectContaining({ name: 'Ana Ejemplo ana', created_by: users.ana, role_code: OWNER, status: 'active' }));
        // The account without a name: the part of the email; the pending one has an organization too
        expect((await orgOf('plain'))[0].name).toBe(`${run}-plain`);
        expect(await orgOf('pending')).toHaveLength(1);
        // The super admin and the deleted account have none
        expect(await orgOf('super')).toEqual([]);
        expect(await orgOf('gone')).toEqual([]);

        const tenantOfNote = async (code: string) => (await ds.query('SELECT tenant_id FROM tenshi_test_tenant_notes WHERE code = ?', [`${run}-${code}`]))[0].tenant_id;
        expect(await tenantOfNote('a1')).toBe(ana[0].id);
        expect(await tenantOfNote('a2')).toBe(ana[0].id);
        expect(await tenantOfNote('p1')).toBe((await orgOf('plain'))[0].id);
        // Nothing is guessed: no account, a deleted one and the super admin stay without organization and are listed
        for (const code of ['g1', 's1', 'nobody']) expect(await tenantOfNote(code)).toBeNull();
        const left = result.leftOut.find(item => item.table === 'tenshi_test_tenant_notes')!;
        expect(left.rows).toBe(3);
        expect(left.accounts).toEqual(expect.arrayContaining([users.gone, users.super]));

        // By parent: the document by its account, the chunk by its document, the vector by its chunk (the other source stays)
        const [movedDocument] = await ds.query('SELECT tenant_id, space FROM rag_documents WHERE id = ?', [doc.insertId]);
        // 3.1.8: the source is the organization's now (its space; its chunk and vector are searched with that scope)
        expect(movedDocument).toEqual({ tenant_id: ana[0].id, space: `org:${ana[0].id}` });
        expect((await ds.query('SELECT scope_key FROM rag_chunks WHERE id = ?', [chunk.insertId]))[0].scope_key).toBe(`org:${ana[0].id}/default`);
        expect((await ds.query('SELECT tenant_id FROM rag_chunks WHERE id = ?', [chunk.insertId]))[0].tenant_id).toBe(ana[0].id);
        expect((await ds.query("SELECT tenant_id FROM embedding_vectors WHERE source = 'rag_chunk' AND source_id = ?", [String(chunk.insertId)]))[0].tenant_id).toBe(ana[0].id);
        expect((await ds.query("SELECT tenant_id FROM embedding_vectors WHERE source = 'other' AND source_id = ?", [`${run}-other`]))[0].tenant_id).toBeNull();
        // The quota owner of an upload follows the organization
        const plainOrg = (await orgOf('plain'))[0].id;
        expect((await ds.query('SELECT tenant_id, owner_id, user_id FROM uploads WHERE upload_id = ?', [`${run}-up`]))[0])
            .toEqual({ tenant_id: plainOrg, owner_id: plainOrg, user_id: users.plain });
        expect((await ds.query('SELECT tenant_id FROM ai_conversations WHERE title = ?', [`${run}-conv`]))[0].tenant_id).toBe(ana[0].id);

        // Billing: the subscription and the wallet went to the organization of the account
        expect((await ds.query('SELECT current_owner, tenant_id, user_id FROM subscriptions WHERE user_id = ?', [users.ana]))[0])
            .toEqual({ current_owner: ana[0].id, tenant_id: ana[0].id, user_id: users.ana });
        expect((await ds.query('SELECT owner_type, owner_id, tenant_id FROM credit_wallets WHERE owner_id = ?', [ana[0].id]))[0])
            .toEqual({ owner_type: 'organization', owner_id: ana[0].id, tenant_id: ana[0].id });
        expect(result.billing.moved.find(item => item.from === users.ana)?.to).toBe(ana[0].id);

        // One audit row with the counts, not one per organization
        const audit = await ds.query("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'organization.created' AND created_date >= ?", [startedAt]);
        expect(Number(audit[0].total)).toBe(1);

        // Again: nothing more is created or filled, the same rows are listed
        const again = await migrateToMulti(ds, moduleRegistry, multiConfig,
            { confirmation: TO_MULTI_CONFIRMATION, backupDir: BACKUP_DIR, strategy: 'per-user' });
        expect(again.organizationsCreated).toBe(0);
        expect(again.membershipsCreated).toBe(0);
        expect(again.rowsFilled.every(item => item.rows === 0)).toBe(true);
        expect(again.billing.moved).toEqual([]);
        expect(again.leftOut.find(item => item.table === 'tenshi_test_tenant_notes')!.rows).toBe(3);
        expect(await orgOf('ana')).toHaveLength(1);
    });
});
