import type { DataSource } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { withTransaction } from '@TenshiJS/persistance/Transaction';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { describeWithDb } from '../support/testEnv';

/*
    What a query gives back is the same on the four engines (MariaDB, MySQL, PostgreSQL and SQL Server): the dates, the numbers,
    the texts, what an INSERT or an UPDATE answers and the codes of the errors. The same file runs on each one.
*/

const config = ConfigManager.getInstance().getConfig();
const TABLE = 'tenshi_test_engine_values';

describeWithDb('the same values on every engine', () => {
    let ds: DataSource;
    const drop = () => ds.query(`DROP TABLE IF EXISTS ${TABLE}`);

    beforeAll(async () => {
        ds = await Database.getInstance(applicationEntities(config));
        await drop();
        await ds.query('CREATE TABLE `tenshi_test_engine_values` (`id` int NOT NULL AUTO_INCREMENT, `code` varchar(40) NOT NULL, `total` int NOT NULL DEFAULT 0, ' +
            '`amount` decimal(12, 2) NULL, `big` bigint NULL, `is_on` tinyint(1) NOT NULL DEFAULT 0, `body` text NULL, `at` datetime NULL, `exact` datetime(6) NULL, `day` date NULL, ' +
            '`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (`id`), UNIQUE INDEX `IDX_test_engine_values_code` (`code`)) ENGINE=InnoDB');
    });

    afterAll(async () => {
        await drop();
        await Database.closeConnection();
    });

    beforeEach(() => ds.query(`DELETE FROM ${TABLE}`));

    it('a date is the same moment for the application and for the server', async () => {
        const now = new Date(Math.floor(Date.now() / 1000) * 1000);
        await ds.query('INSERT INTO tenshi_test_engine_values (code, at, exact, day) VALUES (?, ?, ?, ?)', ['date', now, now, '2026-03-04']);
        const [row] = await ds.query('SELECT at, exact, day, created_date, NOW() AS server_now, TIMESTAMPDIFF(SECOND, at, created_date) AS apart FROM tenshi_test_engine_values');
        expect(row.at.getTime()).toBe(now.getTime());
        expect(row.exact.getTime()).toBe(now.getTime());
        // The date the server writes and the one it says are now, not some hours away
        expect(Math.abs(row.created_date.getTime() - now.getTime())).toBeLessThan(30_000);
        expect(Math.abs(row.server_now.getTime() - now.getTime())).toBeLessThan(30_000);
        expect(Math.abs(Number(row.apart))).toBeLessThan(30);
        expect([row.day.getFullYear(), row.day.getMonth() + 1, row.day.getDate()]).toEqual([2026, 3, 4]);
        const [{ found }] = await ds.query('SELECT COUNT(*) AS found FROM tenshi_test_engine_values WHERE at = ? AND created_date > DATE_SUB(NOW(), INTERVAL 1 MINUTE)', [now]);
        expect(Number(found)).toBe(1);
        // What is saved "now" is never in the future
        await ds.query('UPDATE tenshi_test_engine_values SET at = ?', [new Date()]);
        expect((await ds.query('SELECT id FROM tenshi_test_engine_values WHERE at <= ?', [new Date()])).length).toBe(1);
    });

    it('numbers and texts', async () => {
        const body = "it's a \\ \"test\"\nwith ñ, 日本 and 🐕 100% ? `x`";
        await ds.query('INSERT INTO tenshi_test_engine_values (code, total, amount, big, is_on, body) VALUES (?, ?, ?, ?, ?, ?)', ['Ana@Example.com', 7, '1234.50', 9007199254740991, true, body]);
        const [row] = await ds.query('SELECT * FROM tenshi_test_engine_values WHERE code = ?', ['ana@example.com']);
        expect(row).toEqual(expect.objectContaining({ code: 'Ana@Example.com', total: 7, is_on: 1, body }));
        expect(Number(row.amount)).toBe(1234.5);
        expect(Number(row.big)).toBe(9007199254740991);
        const [sums] = await ds.query('SELECT COUNT(*) AS n, SUM(total) AS total, IFNULL(MAX(day), ?) AS nothing FROM tenshi_test_engine_values', [null]);
        expect([Number(sums.n), Number(sums.total), sums.nothing]).toEqual([1, 7, null]);
        expect((await ds.query('SELECT id FROM tenshi_test_engine_values WHERE code LIKE ?', ['%EXAMPLE%'])).length).toBe(1);
        expect((await ds.query('SELECT id FROM tenshi_test_engine_values WHERE body LIKE ?', ['%100\\%%'])).length).toBe(1);
        // The same search built by the ORM: an escaped _ and a [ are letters, not patterns
        await ds.query("INSERT INTO tenshi_test_engine_values (code) VALUES ('A_1[x]'), ('AB1[x]'), ('A_1x')");
        const search = (pattern: string) => ds.createQueryBuilder().select('v.code', 'code').from(TABLE, 'v').where('v.code LIKE :pattern', { pattern }).orderBy('v.code').getRawMany();
        expect((await search('a\\_1%')).map(row => row.code).sort()).toEqual(['A_1[x]', 'A_1x']);
        expect((await search('%[x]')).map(row => row.code).sort()).toEqual(['AB1[x]', 'A_1[x]']);
    });

    it('what a write answers: the new id and the rows it touched', async () => {
        const first = await ds.query("INSERT INTO tenshi_test_engine_values (code, total) VALUES ('a', 1)");
        const [{ id }] = await ds.query("SELECT id FROM tenshi_test_engine_values WHERE code = 'a'");
        expect(first.insertId).toBe(id);
        expect(first.affectedRows).toBe(1);
        const both = 'INSERT INTO tenshi_test_engine_values (code, total) VALUES (?, ?) ON DUPLICATE KEY UPDATE total = total + VALUES(total)';
        await ds.query(both, ['a', 5]);
        await ds.query(both, ['b', 5]);
        expect((await ds.query('SELECT code, total FROM tenshi_test_engine_values ORDER BY code')).map((row: any) => ({ ...row }))).toEqual([{ code: 'a', total: 6 }, { code: 'b', total: 5 }]);
        expect((await ds.query("INSERT IGNORE INTO tenshi_test_engine_values (code) VALUES ('a')")).affectedRows).toBe(0);
        expect((await ds.query('UPDATE tenshi_test_engine_values SET total = 0 WHERE total > ? ORDER BY id LIMIT 1', [0])).affectedRows).toBe(1);
        expect((await ds.query('DELETE FROM tenshi_test_engine_values WHERE code IN (?)', [['a', 'b', 'c']])).affectedRows).toBe(2);
    });

    it('a repeated value has the same code of error, and the transaction goes on after it', async () => {
        await withTransaction(async (manager) => {
            await manager.query("INSERT INTO tenshi_test_engine_values (code) VALUES ('one')");
            await expect(manager.query("INSERT INTO tenshi_test_engine_values (code) VALUES ('ONE')")).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
            await manager.query("INSERT INTO tenshi_test_engine_values (code) VALUES ('two')");
        });
        expect((await ds.query('SELECT code FROM tenshi_test_engine_values ORDER BY code')).map((row: any) => row.code)).toEqual(['one', 'two']);
    });

    it('adds up the rows it locks', async () => {
        await ds.query("INSERT INTO tenshi_test_engine_values (code, total) VALUES ('a', 1), ('b', 2), ('c', 4)");
        const total = await withTransaction(async (manager) =>
            (await manager.query('SELECT COALESCE(SUM(total), 0) AS total FROM tenshi_test_engine_values WHERE total > ? FOR UPDATE', [1]))[0].total);
        expect(Number(total)).toBe(6);
    });
});
