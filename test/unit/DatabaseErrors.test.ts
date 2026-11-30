import { DatabaseStartupError, explainDatabaseError, isMissingDatabaseError } from '@TenshiJS/persistance/DatabaseErrors';
import { migrationClassBase, migrationSource, writeMigrationFile } from '@TenshiJS/persistance/Setup';
import fs from 'fs';
import path from 'path';

const db = { TYPE: 'mariadb', HOST: 'db.internal', PORT: 3306, USER: 'app', NAME: 'shop' };

describe('database start errors', () => {
    it('says what to do for each usual failure', () => {
        const refused = explainDatabaseError(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }), db);
        expect(refused).toBeInstanceOf(DatabaseStartupError);
        expect(refused.reason).toBe('unreachable');
        expect(refused.message).toContain('db.internal:3306');

        const missing = explainDatabaseError(Object.assign(new Error("Unknown database 'shop'"), { code: 'ER_BAD_DB_ERROR', errno: 1049 }), db);
        expect(missing.reason).toBe('missing_database');
        expect(missing.message).toContain('npm run setup');
        expect(missing.message).toContain('CREATE DATABASE `shop`');
        expect(isMissingDatabaseError({ errno: 1049 })).toBe(true);

        const denied = explainDatabaseError(Object.assign(new Error("Access denied for user 'app'@'x' (using password: YES)"), { code: 'ER_ACCESS_DENIED_ERROR' }), db);
        expect(denied.reason).toBe('access_denied');
        expect(denied.message).toContain('DB.PASSWORD');

        const noRights = explainDatabaseError({ code: 'ER_DBACCESS_DENIED_ERROR', errno: 1044, message: 'denied' }, db);
        expect(noRights.message).toContain('GRANT ALL PRIVILEGES ON `shop`');
    });

    it('never repeats secrets of the original message', () => {
        const other = explainDatabaseError(new Error('failed for mysql://app:s3cret@db.internal/shop?password=s3cret'), db);
        expect(other.reason).toBe('other');
        expect(other.message).not.toContain('s3cret');
    });

    it('keeps an error that was already explained', () => {
        const explained = new DatabaseStartupError('x', 'pending_migrations');
        expect(explainDatabaseError(explained, db)).toBe(explained);
    });
});

describe('migration files of the CLI', () => {
    const dir = path.resolve(__dirname, '../../.tmp-test/migrations-cli');
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('makes a class name from the name given', () => {
        expect(migrationClassBase('add_orders')).toBe('AddOrders');
        expect(migrationClassBase('AddOrders')).toBe('AddOrders');
        expect(migrationClassBase('add-orders table')).toBe('AddOrdersTable');
        expect(() => migrationClassBase('')).toThrow('starts with a letter');
        expect(() => migrationClassBase('2fast')).toThrow('starts with a letter');
    });

    it('writes a migration that TypeORM can load, with every query as a string literal', () => {
        const source = migrationSource('AddOrders1795478499999', ['CREATE TABLE `o` (`id` int, `n` varchar(10) DEFAULT "a`b")'], ['DROP TABLE `o`']);
        expect(source).toContain('export class AddOrders1795478499999 implements MigrationInterface');
        expect(source).toContain('name = "AddOrders1795478499999"');
        expect(source).toContain(JSON.stringify('CREATE TABLE `o` (`id` int, `n` varchar(10) DEFAULT "a`b")'));

        const file = writeMigrationFile('add_orders', ['SELECT 1'], [], dir, 1795478499999);
        expect(path.basename(file)).toBe('1795478499999-AddOrders.ts');
        expect(fs.readFileSync(file, 'utf8')).toContain('await queryRunner.query("SELECT 1");');
        expect(() => writeMigrationFile('add_orders', [], [], dir, 1795478499999)).toThrow('already exists');

        const loaded = require(file);
        expect(typeof loaded.AddOrders1795478499999.prototype.up).toBe('function');
    });
});
