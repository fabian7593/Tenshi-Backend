import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { schemaDiff } from '@TenshiJS/persistance/Setup';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { OrganizationAgency1795478403900 } from '@TenshiJS/migrations/organization/1795478403900-OrganizationAgency';
import { SessionViaAgency1795478404000 } from '@TenshiJS/migrations/auth/1795478404000-SessionViaAgency';
import { SessionViaAgencyIndex1795478404010 } from '@TenshiJS/migrations/auth/1795478404010-SessionViaAgencyIndex';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    against MariaDB: the migration of the agency shape (2.1l.2). The columns parent_id, transferred_at, collaborator_role and billing_mode,
    the index of parent_id and the two tables of the team access exist and match the entities; the companies that exist before it are not
    touched (parent_id stays null); running it again changes nothing; one rule per role and one assignment per person and workspace.
    It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();

describeWithDb('migration OrganizationAgency: parent_id, the rules and the assignments', () => {
    let dataSource: DataSource;
    const created: string[] = [];

    async function company(name: string): Promise<string> {
        const id = randomUUID();
        await dataSource.query("INSERT INTO organizations (id, name, status, created_by) VALUES (?, ?, 'active', ?)", [id, name, `${run}-user`]);
        created.push(id);
        return id;
    }
    const upAgain = async () => {
        const runner = dataSource.createQueryRunner();
        try {
            await new OrganizationAgency1795478403900().up(runner);
            // The column and the index of the sessions belong to the auth module (its folder), not to the organizations
            await new SessionViaAgency1795478404000().up(runner);
            await new SessionViaAgencyIndex1795478404010().up(runner);
        } finally {
            await runner.release();
        }
    };

    beforeAll(async () => {
        dataSource = await Database.getInstance(applicationEntities(config));
        await upAgain();
    });

    afterAll(async () => {
        if (created.length > 0) {
            await dataSource.query('DELETE FROM organization_client_assignments WHERE agency_id IN (?)', [created]);
            await dataSource.query('DELETE FROM organization_agency_rules WHERE agency_id IN (?)', [created]);
            await dataSource.query('DELETE FROM organizations WHERE id IN (?)', [created]);
        }
        await Database.closeConnection();
    });

    it('the columns, the index and the two tables exist, and the schema matches the entities', async () => {
        const columns: Array<{ COLUMN_NAME: string }> = await dataSource.query(
            "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organizations'");
        expect(columns.map(column => column.COLUMN_NAME)).toEqual(expect.arrayContaining(['parent_id', 'transferred_at', 'collaborator_role', 'billing_mode']));
        const [index]: Array<{ n: number }> = await dataSource.query(
            "SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organizations' AND INDEX_NAME = 'IDX_organizations_parent'");
        expect(Number(index.n)).toBe(1);
        const [{ tables }] = await dataSource.query(
            "SELECT COUNT(*) AS tables FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('organization_agency_rules', 'organization_client_assignments')");
        expect(Number(tables)).toBe(2);
        // user_sessions.via_agency_id and its index (the migrations live in the folder of the auth module)
        const [sessions]: Array<{ n: number }> = await dataSource.query(
            "SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_sessions' AND INDEX_NAME = 'IDX_user_sessions_via_agency'");
        expect(Number(sessions.n)).toBe(2);
        expect((await schemaDiff(dataSource)).up).toEqual([]);
    });

    it('a company that exists keeps no parent: it is a normal company, and running the migration again changes nothing', async () => {
        const id = await company(`Old company ${run}`);
        const read = async () => (await dataSource.query('SELECT parent_id, transferred_at, collaborator_role, billing_mode FROM organizations WHERE id = ?', [id]))[0];
        const before = await read();
        expect(before).toEqual({ parent_id: null, transferred_at: null, collaborator_role: null, billing_mode: null });
        await upAgain();
        expect(await read()).toEqual(before);
    });

    it('one rule per role of an agency and one assignment per person and workspace (the database refuses a second one)', async () => {
        const agency = await company(`Agency ${run}`);
        const client = await company(`Client ${run}`);
        await dataSource.query('UPDATE organizations SET parent_id = ? WHERE id = ?', [agency, client]);
        const rule = () => dataSource.query("INSERT INTO organization_agency_rules (agency_id, agency_role_code, client_role_code, scope) VALUES (?, 'member', 'member', 'assigned')", [agency]);
        await rule();
        await expect(rule()).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
        const assign = () => dataSource.query('INSERT INTO organization_client_assignments (agency_id, client_id, user_id) VALUES (?, ?, ?)', [agency, client, `${run}-user`]);
        await assign();
        await expect(assign()).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
        const [row] = await dataSource.query('SELECT scope, is_deleted FROM organization_agency_rules WHERE agency_id = ?', [agency]);
        expect(row).toEqual({ scope: 'assigned', is_deleted: 0 });
    });
});
