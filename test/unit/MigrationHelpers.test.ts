import path from 'path';
import {
    addColumnIfMissing, assertIdentifier, assertMySqlFamily, dropColumnIfExists, quoteIdentifier, uuidColumnType,
    vectorColumnDefinition, vectorIndexDefinition, vectorIndexName, addVectorColumn, dropVectorColumn
} from '@TenshiJS/persistance/MigrationHelpers';
import { CORE_MIGRATIONS_DIR, CORE_VECTOR_MIGRATIONS_DIR, APP_MIGRATIONS_DIR, VECTOR_SAMPLE_MIGRATIONS_DIR, loadMigrationClasses, coreModuleMigrationsDir, appModuleMigrationsDir } from '@TenshiJS/persistance/MigrationRunner';

/** A query runner that records the SQL and answers hasColumn / the index count. */
function fakeRunner(options: { type?: string; columns?: string[]; indexes?: string[]; uuid?: boolean } = {}) {
    const queries: Array<{ sql: string; params?: any[] }> = [];
    return {
        queries,
        connection: { options: { type: options.type ?? 'mariadb' }, driver: { uuidColumnTypeSuported: options.uuid ?? true } },
        hasColumn: async (_table: string, column: string) => (options.columns ?? []).includes(column),
        query: async (sql: string, params?: any[]) => {
            queries.push({ sql, params });
            if (sql.includes('information_schema.STATISTICS')) {
                return [{ n: (options.indexes ?? []).includes(params?.[1]) ? 1 : 0 }];
            }
            return [];
        },
    } as any;
}

describe('MigrationHelpers', () => {
    it('only accepts plain identifiers', () => {
        expect(assertIdentifier('users')).toBe('users');
        expect(quoteIdentifier('sessions_valid_after')).toBe('`sessions_valid_after`');
        for (const bad of ['', 'a b', 'x`; DROP TABLE users; --', '1abc', 'a.b', 'a'.repeat(65), null as any]) {
            expect(() => assertIdentifier(bad)).toThrow('Invalid SQL identifier');
        }
    });

    it('uses the same UUID column type as TypeORM', () => {
        expect(uuidColumnType(fakeRunner({ uuid: true }))).toBe('uuid');
        expect(uuidColumnType(fakeRunner({ uuid: false }))).toBe('varchar(36)');
    });

    it('takes the engines Tenshi speaks and refuses the others', () => {
        expect(() => assertMySqlFamily(fakeRunner({ type: 'mariadb' }), 'X')).not.toThrow();
        expect(() => assertMySqlFamily(fakeRunner({ type: 'mysql' }), 'X')).not.toThrow();
        expect(() => assertMySqlFamily(fakeRunner({ type: 'postgres' }), 'X')).not.toThrow();
        expect(() => assertMySqlFamily(fakeRunner({ type: 'mssql' }), 'X')).not.toThrow();
        expect(() => assertMySqlFamily(fakeRunner({ type: 'oracle' }), 'X')).toThrow(/cannot run on "oracle"/);
    });

    it('adds and drops columns only when needed', async () => {
        const runner = fakeRunner({ columns: ['present'] });
        expect(await addColumnIfMissing(runner, 'users', 'present', 'datetime NULL')).toBe(false);
        expect(await addColumnIfMissing(runner, 'users', 'missing', 'datetime NULL')).toBe(true);
        expect(await dropColumnIfExists(runner, 'users', 'missing')).toBe(false);
        expect(await dropColumnIfExists(runner, 'users', 'present')).toBe(true);
        expect(runner.queries.map((q: any) => q.sql)).toEqual([
            'ALTER TABLE `users` ADD `missing` datetime NULL',
            'ALTER TABLE `users` DROP COLUMN `present`',
        ]);
    });

    it('writes the vector column and index definitions of MariaDB', () => {
        expect(vectorColumnDefinition('embedding', 384)).toBe('`embedding` VECTOR(384) NOT NULL');
        expect(vectorIndexDefinition({ table: 'notes', column: 'embedding' })).toBe('VECTOR INDEX `idx_notes_embedding` (`embedding`) M=8 DISTANCE=cosine');
        expect(vectorIndexDefinition({ table: 'notes', column: 'embedding', distance: 'euclidean', m: 16, indexName: 'my_index' }))
            .toBe('VECTOR INDEX `my_index` (`embedding`) M=16 DISTANCE=euclidean');
        expect(vectorIndexName('notes', 'embedding')).toBe('idx_notes_embedding');
        expect(() => vectorColumnDefinition('embedding', 0)).toThrow('dimensions');
        expect(() => vectorColumnDefinition('embedding', 1.5)).toThrow('dimensions');
        expect(() => vectorIndexDefinition({ table: 'notes', column: 'embedding', m: 2 })).toThrow('M');
        expect(() => vectorIndexDefinition({ table: 'notes', column: 'embedding', distance: 'dot' as any })).toThrow('distance');
    });

    it('adds a vector column with its index, and drops both', async () => {
        const runner = fakeRunner();
        await addVectorColumn(runner, { table: 'notes', column: 'embedding', dimensions: 3 });
        expect(runner.queries.filter((q: any) => q.sql.startsWith('ALTER')).map((q: any) => q.sql)).toEqual([
            'ALTER TABLE `notes` ADD `embedding` VECTOR(3) NOT NULL',
            'ALTER TABLE `notes` ADD VECTOR INDEX `idx_notes_embedding` (`embedding`) M=8 DISTANCE=cosine',
        ]);

        const existing = fakeRunner({ columns: ['embedding'], indexes: ['idx_notes_embedding'] });
        await addVectorColumn(existing, { table: 'notes', column: 'embedding', dimensions: 3 });
        expect(existing.queries.filter((q: any) => q.sql.startsWith('ALTER'))).toEqual([]);
        await dropVectorColumn(existing, { table: 'notes', column: 'embedding' });
        expect(existing.queries.filter((q: any) => q.sql.startsWith('ALTER')).map((q: any) => q.sql)).toEqual([
            'ALTER TABLE `notes` DROP INDEX `idx_notes_embedding`',
            'ALTER TABLE `notes` DROP COLUMN `embedding`',
        ]);
    });
});

describe('migration files', () => {
    it('loads the framework and sample migrations in order, with TypeORM names', () => {
        const core = loadMigrationClasses(CORE_MIGRATIONS_DIR).map(m => m.name);
        const app = loadMigrationClasses(APP_MIGRATIONS_DIR).map(m => m.name);
        expect(core).toEqual(['CoreSchema1795478400000', 'LogProcedures1795478400100', 'SessionsAndRateLimits1795478400200', 'SecurityAndPrivacy1795478400600',
            'TenshiModules1795478401000', 'RolesAndPermissions1795478401300', 'UserSessions1795478401310',
            'RefreshTokenRotation1795478402200', 'PermissionScope1795478402210', 'RefreshTokenGrace1795478402220', 'ApiKeyId1795478402230', 'PendingEmail1795478402240', 'EmailStatus1795478402250']);
        // Nothing of the framework is in src/migrations: it holds only the migrations of the application
        expect(app).toEqual([]);
        expect(appModuleMigrationsDir('catalog')).toBe(path.join(APP_MIGRATIONS_DIR, 'catalog'));
        // The tables of each module are in a subfolder (tenshi/migrations/<module>; src/migrations/<module> for your own):
        // loaded only when the module is on or installed
        expect(loadMigrationClasses(coreModuleMigrationsDir('payments')).map(m => m.name))
            .toEqual(['Payments1795478400820', 'PaymentIdempotency1795478401100', 'PaymentPrices1795478401505', 'Receipts1795478403740', 'RevenueIndexes1795478403790',
                'ReceiptLanguage1795478404410', 'PaymentSeats1795478404510', 'PaymentMethods1795478404580']);
        expect(loadMigrationClasses(coreModuleMigrationsDir('udc')).map(m => m.name))
            .toEqual(['UnitDynamicCentral1795478400130', 'UdcTypesAndMetadata1795478401200', 'UdcTranslationsAndOrder1797600000200']);
        expect(loadMigrationClasses(VECTOR_SAMPLE_MIGRATIONS_DIR).map(m => m.name)).toEqual(['SemanticNotesSample1795478400300']);
        expect(loadMigrationClasses(CORE_VECTOR_MIGRATIONS_DIR).map(m => m.name)).toEqual(['AiChunks1795478400500']);
        for (const name of [...core, ...app]) {
            expect(name).toMatch(/\d{13}$/);
        }
    });

    it('gives no migrations for a folder that does not exist', () => {
        expect(loadMigrationClasses(path.join(__dirname, 'no-such-folder'))).toEqual([]);
    });
});
