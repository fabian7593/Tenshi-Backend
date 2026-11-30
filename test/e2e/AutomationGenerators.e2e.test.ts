import fs from 'fs';
import path from 'path';
import ts from 'typescript';
import { MoreThanOrEqual } from 'typeorm';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { generateModuleFiles } from '../../automation/Automation';
import { extractTestFields, generateE2eTestContent } from '../../automation/AutomationTest';
import { newRunId } from '../support/testEnv';

/*
    The generators of automation/ (npm run automation and npm run autotest) on an entity of the
    tests (TestItem, table tenshi_test_items of the test migrations), written to a folder of
    .tmp-test (never src/):
      1. the DTO, the routes and the e2e test they write compile with the Tenshi of today
         (the TypeScript compiler with the options of tsconfig.json);
      2. the generated e2e test is loaded here, so its tests run (and must pass) in this suite.
*/

const ROOT = path.resolve(__dirname, '../..');
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const OUT = path.join(ROOT, '.tmp-test', `automation-${run}`);
const ENTITY_FILE = path.join(ROOT, 'test', 'support', 'entities', 'TestItem.ts');
const MODULE_DIR = path.join(OUT, 'modules', 'testitem');

/** A relative import from [fromDir] to [file] (without the extension), with "/" on every system. */
function importFrom(fromDir: string, file: string): string {
    const relative = path.relative(fromDir, file).replace(/\.ts$/, '').split(path.sep).join('/');
    return relative.startsWith('.') ? relative : `./${relative}`;
}

// Written while the suite is collected: the generated test is required below and adds its tests
const generated = generateModuleFiles('TestItem', ENTITY_FILE, MODULE_DIR, {
    entityImport: importFrom(path.join(MODULE_DIR, 'dtos'), ENTITY_FILE),
    dtoImport: '../dtos/TestItemDTO',
    // The super administrator has every permission, so the module name needs no declaration
    roleModule: 'TEST',
});
const fields = extractTestFields(ENTITY_FILE, 'TestItem');
const TEST_FILE = path.join(OUT, 'TestItem.generated.ts');
fs.writeFileSync(TEST_FILE, generateE2eTestContent('TestItem', fields, {
    entityImport: importFrom(OUT, ENTITY_FILE),
    routesImport: './modules/testitem/routers/TestItemRoutes',
}));

/** The errors of the TypeScript compiler for [files], with the options of tsconfig.json. */
function compileErrors(files: string[]): string[] {
    const configFile = ts.readConfigFile(path.join(ROOT, 'tsconfig.json'), ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, ROOT);
    const program = ts.createProgram(files, { ...parsed.options, noEmit: true });
    const ownFiles = new Set(files.map(file => path.resolve(file).toLowerCase()));
    return ts.getPreEmitDiagnostics(program)
        .filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error)
        // Errors of the generated files, or of anything they make the compiler read
        .map(diagnostic => {
            const where = diagnostic.file ? path.relative(ROOT, diagnostic.file.fileName) : '';
            const inOwn = diagnostic.file ? ownFiles.has(path.resolve(diagnostic.file.fileName).toLowerCase()) : false;
            return `${inOwn ? '' : '(imported) '}${where}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`;
        });
}

// After every test of the file (also the generated ones): the rows written to the logs and the
// audit trail, and the generated files
afterAll(async () => {
    if (process.env.TENSHI_TEST_DB_AVAILABLE === '1') {
        const ds = await Database.getInstance();
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        // The sessions of the logins of the run
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await Database.closeConnection();
    }
    fs.rmSync(OUT, { recursive: true, force: true });
});

describe('e2e: the code generators of automation/ write code that compiles and tests that pass', () => {

    it('writes the DTO and the routes once (an existing file is never overwritten)', () => {
        expect(generated.dtoCreated && generated.routesCreated).toBe(true);
        const again = generateModuleFiles('TestItem', ENTITY_FILE, MODULE_DIR);
        expect(again.dtoCreated || again.routesCreated).toBe(false);
        const routes = fs.readFileSync(generated.routesFile, 'utf8');
        // The POST requires the fields that are not nullable and have no default
        expect(routes).toContain('req.body.code,');
        expect(routes).toContain('req.body.name');
        expect(routes).not.toContain('req.body.tenant');
        expect(routes).toContain('.isValidateRole("TEST")');
    });

    it('the generated DTO, routes and e2e test compile with the Tenshi of today', () => {
        expect(compileErrors([generated.dtoFile, generated.routesFile, TEST_FILE])).toEqual([]);
    });
});

// The tests of the generated e2e test (they log in as the super administrator and clean their rows)
// eslint-disable-next-line @typescript-eslint/no-var-requires
require(TEST_FILE);
