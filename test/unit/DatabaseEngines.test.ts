import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import {
    createDatabaseAdvice, databaseFamily, DatabaseTarget, explainDatabaseError, isMissingDatabaseError, isMissingRightError
} from '@TenshiJS/persistance/DatabaseErrors';
import { createDatabaseStatements } from '@TenshiJS/persistance/Setup';
import { engineSettingProblems, engineVersionProblem } from '@TenshiJS/persistance/EngineCheck';
import { runDoctor } from '@TenshiJS/persistance/Doctor';
import { DB_DEFAULTS, DB_TYPES, defaultAnswers, mergeAnswers, validateAnswers } from '../../automation/Init';

/* What changes around the engine (DB.TYPE): the errors of the start, how the database is created, what the server needs, and the installer. */

const target = (TYPE: string, PORT: number): DatabaseTarget => ({ TYPE, HOST: 'db.internal', PORT, USER: 'app', NAME: 'shop' });
const postgres = target('postgres', 5432);
const mssql = target('mssql', 1433);
const fail = (code: string, extra: object = {}) => Object.assign(new Error('driver text'), { code }, extra);

describe('the errors of the start, by engine', () => {
    it('mariadb and mysql are one family; the others are their own', () => {
        expect(['mariadb', 'mysql', 'postgres', 'mssql'].map(databaseFamily)).toEqual(['mysql', 'mysql', 'postgres', 'mssql']);
    });

    it('PostgreSQL: a missing database, a wrong password, a refused address and no rights', () => {
        const missing = explainDatabaseError(fail('3D000'), postgres);
        expect(missing.reason).toBe('missing_database');
        expect(missing.message).toContain('npm run setup');
        expect(missing.message).toContain(`CREATE DATABASE "shop" ENCODING 'UTF8'`);
        expect(isMissingDatabaseError({ code: '3D000' })).toBe(true);

        const denied = explainDatabaseError(fail('28P01'), postgres);
        expect(denied.reason).toBe('access_denied');
        expect(denied.message).toContain('DB.PASSWORD');
        expect(denied.message).not.toContain('pg_hba.conf');
        expect(explainDatabaseError(fail('28000'), postgres).message).toContain('pg_hba.conf');

        const noRights = explainDatabaseError(fail('42501'), postgres);
        expect(noRights.reason).toBe('access_denied');
        expect(noRights.message).toContain('ALTER DATABASE "shop" OWNER TO "app"');
    });

    it('SQL Server: a server that does not answer, a wrong password and a database it cannot open', () => {
        for (const code of ['ESOCKET', 'ETIMEOUT', 'EINSTLOOKUP', 'ECONNREFUSED']) {
            const unreachable = explainDatabaseError(fail(code), mssql);
            expect(unreachable.reason).toBe('unreachable');
            expect(unreachable.message).toContain('db.internal:1433');
        }
        const denied = explainDatabaseError(fail('ELOGIN'), mssql);
        expect(denied.reason).toBe('access_denied');
        expect(denied.message).toContain('DB.PASSWORD');
        expect(denied.message).toContain('mixed mode');
        // The driver may keep only the message, or the number inside the original error
        for (const error of [fail('ELOGIN', { message: 'Cannot open database "shop" requested by the login.' }), fail('ELOGIN', { originalError: { number: 4060 } })]) {
            const missing = explainDatabaseError(error, mssql);
            expect(missing.reason).toBe('missing_database');
            expect(missing.message).toContain('CREATE DATABASE [shop]');
            expect(missing.message).toContain('READ_COMMITTED_SNAPSHOT ON');
        }
    });

    it('says who may not create a database, and what the administrator runs', () => {
        expect([{ code: 'ER_DBACCESS_DENIED_ERROR' }, { errno: 1044 }, { code: '42501' }, { number: 262 }, { originalError: { number: 262 } }].every(isMissingRightError)).toBe(true);
        expect([{ code: '3D000' }, { code: 'ELOGIN' }, new Error('x')].some(isMissingRightError)).toBe(false);
        expect(createDatabaseAdvice(postgres)).toBe(`CREATE DATABASE "shop" OWNER "app" ENCODING 'UTF8' TEMPLATE template0;`);
        expect(createDatabaseAdvice(mssql)).toContain('ALTER ROLE db_owner ADD MEMBER [app]');
        expect(createDatabaseAdvice(target('mysql', 3306))).toContain("GRANT ALL PRIVILEGES ON `shop`.* TO 'app'@'%'");
    });
});

describe('the statements that create the database', () => {
    it('one per engine; SQL Server also turns on the reads that do not wait', () => {
        expect(createDatabaseStatements('mariadb', 'shop')).toEqual(['CREATE DATABASE IF NOT EXISTS `shop` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci']);
        expect(createDatabaseStatements('postgres', 'shop')).toEqual([`CREATE DATABASE "shop" ENCODING 'UTF8' TEMPLATE template0`]);
        expect(createDatabaseStatements('mssql', 'shop', 'SQL_Latin1_General_CP1_CI_AS'))
            .toEqual(['CREATE DATABASE [shop]', 'ALTER DATABASE [shop] SET READ_COMMITTED_SNAPSHOT ON']);
    });

    it('a server of SQL Server that tells capital letters apart gets a database that does not', () => {
        for (const collation of ['Latin1_General_CS_AS', 'Latin1_General_BIN', 'Latin1_General_100_BIN2', 'Latin1_General_100_CS_AS_SC']) {
            expect(createDatabaseStatements('mssql', 'shop', collation)[0]).toBe('CREATE DATABASE [shop] COLLATE Latin1_General_100_CI_AS_SC');
        }
    });
});

describe('what the server needs', () => {
    const version = (value: unknown) => async () => [{ version_number: value }];

    it('the minimum version of each engine', async () => {
        expect(await engineVersionProblem('postgres', version('130012'))).toContain('PostgreSQL 14 or newer');
        expect(await engineVersionProblem('postgres', version('140005'))).toBeNull();
        expect(await engineVersionProblem('postgres', version('170002'))).toBeNull();
        expect(await engineVersionProblem('mssql', version(15))).toContain('SQL Server 2022 or newer');
        expect(await engineVersionProblem('mssql', version(16))).toBeNull();
        expect(await engineVersionProblem('mariadb', async () => { throw new Error('nothing to ask'); })).toBeNull();
    });

    const source = (type: string, rows: object[]) => ({ options: { type }, query: async () => rows }) as any;

    it('the settings of the database, each one with what repairs it', async () => {
        expect(await engineSettingProblems(source('postgres', [{ name: 'citext' }]))).toEqual([]);
        expect(await engineSettingProblems(source('postgres', []))).toEqual([expect.stringContaining('CREATE EXTENSION IF NOT EXISTS citext')]);
        const row = (snapshot_on: number, collation_name: string) => source('mssql', [{ database_name: 'shop', snapshot_on, collation_name }]);
        expect(await engineSettingProblems(row(1, 'SQL_Latin1_General_CP1_CI_AS'))).toEqual([]);
        expect(await engineSettingProblems(row(0, 'Latin1_General_CS_AS')))
            .toEqual([expect.stringContaining('ALTER DATABASE [shop] SET READ_COMMITTED_SNAPSHOT ON'), expect.stringContaining('Latin1_General_CS_AS')]);
        expect(await engineSettingProblems(source('mariadb', []))).toEqual([]);
    });

    it('the doctor says it, and does not look for the index only MariaDB and MySQL have', async () => {
        const database = (extension: object[]) => ({
            options: { type: 'postgres' },
            query: async (sql: string) => sql.includes('server_version_num') ? [{ version_number: '170002' }] : extension,
            createQueryRunner: () => ({ hasTable: async () => false, release: async () => undefined }),
        }) as any;
        const findings = await runDoctor(database([{ name: 'citext' }]));
        expect(findings.find(finding => finding.check === 'rag-fulltext')).toEqual(expect.objectContaining({ level: 'note' }));
        expect(findings.find(finding => finding.check === 'seat-prices')).toEqual(expect.objectContaining({ level: 'note' }));
        expect(findings.find(finding => finding.check === 'engine')).toEqual(expect.objectContaining({ level: 'ok' }));
        expect((await runDoctor(database([]))).find(finding => finding.check === 'engine')).toEqual(expect.objectContaining({ level: 'problem' }));
    });
});

describe('the installer and the engine', () => {
    it('each engine brings its port and its user, unless somebody said others', () => {
        const db = (preset: Record<string, string>, file: object = {}) => mergeAnswers(defaultAnswers(), file, preset).db;
        expect(db({})).toMatchObject({ type: 'mariadb', port: 3306, user: 'root' });
        expect(db({ 'db-type': 'postgres' })).toMatchObject({ type: 'postgres', port: 5432, user: 'postgres' });
        expect(db({ 'db-type': 'mssql' })).toMatchObject({ type: 'mssql', port: 1433, user: 'sa' });
        expect(db({ 'db-type': 'postgres', 'db-port': '6000', 'db-user': 'shop' })).toMatchObject({ port: 6000, user: 'shop' });
        expect(db({}, { db: { type: 'mssql', user: 'shop' } })).toMatchObject({ port: 1433, user: 'shop' });
        expect(Object.keys(DB_DEFAULTS)).toEqual([...DB_TYPES]);
    });

    it('every engine passes the check of the answers, and another one does not', () => {
        const problems = (type: string) => validateAnswers(mergeAnswers(defaultAnswers(), {}, { name: 'Shop', 'db-type': type }), []).filter(problem => problem.startsWith('db.'));
        for (const type of DB_TYPES) expect(problems(type)).toEqual([]);
        expect(problems('oracle')).toEqual(['db.type must be one of mariadb, mysql, postgres, mssql']);
    });
});

describe('npm run test:engines', () => {
    it('starts, and every suite it names is there', () => {
        const root = path.resolve(__dirname, '../..');
        const listed = execFileSync(process.execPath, ['scripts/test-engines.js', '--list'], { cwd: root, encoding: 'utf8' });
        const names = listed.trim().split('\n').flatMap(line => {
            const [level, suites] = line.split(': ');
            return suites.split(', ').map(name => `test/${level}/${name}${level === 'e2e' ? '.e2e' : ''}.test.ts`);
        });
        expect(names.length).toBeGreaterThan(20);
        expect(names.filter(name => !fs.existsSync(path.join(root, name)))).toEqual([]);
    });
});
