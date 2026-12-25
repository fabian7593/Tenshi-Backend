import { DataSource } from 'typeorm';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { RowOwner, forgetGeneratedColumn, scopeKeyExpression, uniquePerOwner } from '@TenshiJS/persistance/MigrationHelpers';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    uniquePerOwner on a real table: a value is unique inside each organization or person, a deleted row gives its value back, and a
    table whose value was unique in the whole application is moved. The table belongs to this run and is dropped at the end.
*/

describeWithDb('integration: a value that is unique inside each owner', () => {
    const run = newRunId().replace(/[^a-z0-9]/gi, '').toLowerCase();
    const table = `it_unique_${run}`;
    let ds: DataSource;

    const make = async (owner: RowOwner, extra = '') => {
        await ds.query(`DROP TABLE IF EXISTS \`${table}\``);
        await ds.query(`CREATE TABLE \`${table}\` (id int UNSIGNED NOT NULL AUTO_INCREMENT, number varchar(255) NULL, tenant_id varchar(36) NULL, user_id varchar(100) NULL, `
            + `is_deleted tinyint NOT NULL DEFAULT 0, ${extra}PRIMARY KEY (id)) ENGINE=InnoDB`);
        await move(owner);
    };
    const move = async (owner: RowOwner) => {
        const runner = ds.createQueryRunner();
        try { await uniquePerOwner(runner, table, owner, `UQ_${table}_number`, ['number']); } finally { await runner.release(); }
    };
    const add = (number: string | null, tenant: string | null = null, user: string | null = null) =>
        ds.query(`INSERT INTO \`${table}\` (number, tenant_id, user_id) VALUES (?, ?, ?)`, [number, tenant, user]);
    const repeated = { code: 'ER_DUP_ENTRY' };

    beforeAll(async () => { ds = await Database.getInstance(); });

    afterAll(async () => {
        await ds.query(`DROP TABLE IF EXISTS \`${table}\``);
        const runner = ds.createQueryRunner();
        try { await forgetGeneratedColumn(runner, table, 'scope_key'); } finally { await runner.release(); }
        await Database.closeConnection();
    });

    it('two organizations have the same number; one organization does not have it twice', async () => {
        await make('organization');
        await add('A-1', 'one');
        await add('A-1', 'two');
        await expect(add('A-1', 'one', 'another person')).rejects.toMatchObject(repeated);
        // Without organizations (single mode) the tenant is empty, and the value is still unique
        await add('A-1');
        await expect(add('A-1')).rejects.toMatchObject(repeated);
        // An optional value may be empty in many rows
        await add(null, 'one');
        await add(null, 'one');
    });

    it('a deleted row gives its number back, as many times as it is deleted', async () => {
        await make('organization');
        for (let time = 0; time < 3; time++) {
            await add('B-1', 'one');
            await ds.query(`UPDATE \`${table}\` SET is_deleted = 1 WHERE number = 'B-1'`);
        }
        await add('B-1', 'one');
        await expect(add('B-1', 'one')).rejects.toMatchObject(repeated);
    });

    it('of a person, of a person inside an organization, and of the whole application', async () => {
        await make('person');
        await add('C-1', null, '1');
        await add('C-1', null, '2');
        await expect(add('C-1', null, '2')).rejects.toMatchObject(repeated);
        await make('organization_person');
        await add('C-1', 'one', '1');
        await add('C-1', 'one', '2');
        await add('C-1', 'two', '1');
        await expect(add('C-1', 'one', '1')).rejects.toMatchObject(repeated);
        await make('app');
        await add('C-1', 'one', '1');
        await expect(add('C-1', 'two', '2')).rejects.toMatchObject(repeated);
    });

    it('moves a table whose value was unique in the whole application, and can run again', async () => {
        await make('organization', `UNIQUE INDEX \`UQ_${table}_number\` (number), `);
        await add('D-1', 'one');
        await add('D-1', 'two');
        await move('organization');
        await expect(add('D-1', 'two')).rejects.toMatchObject(repeated);
        // What TypeORM compares with the entity
        const [row] = await ds.query("SELECT `value` FROM typeorm_metadata WHERE `type` = 'GENERATED_COLUMN' AND `schema` = DATABASE() AND `table` = ? AND `name` = 'scope_key'", [table]);
        expect(row.value).toBe(scopeKeyExpression('organization'));
    });
});
