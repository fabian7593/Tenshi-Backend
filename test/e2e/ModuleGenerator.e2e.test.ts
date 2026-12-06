import fs from 'fs';
import path from 'path';
import ts from 'typescript';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { RouteRegistry } from '@TenshiJS/openapi/RouteRegistry';
import { buildOpenApiDocument } from '@TenshiJS/openapi/OpenApiBuilder';
import { moduleSpec, planModule, writeModule } from '../../automation/ModuleGenerator';
import { newRunId } from '../support/testEnv';
import { hasHeaderBlock } from '../support/headerBlock';

/*
    The module generator of (npm run tenshi generate module <Name>), end to end. It writes a
    module with fields of every type to a folder of .tmp-test (never src/), with relative imports:
      1. every generated file compiles with the Tenshi of today (the TypeScript compiler, the options of tsconfig.json);
      2. the module is registered like a real one: its migration creates the table (and runs again without
         harm), its permissions are seeded, its events are audited;
      3. the unit, integration and e2e tests it wrote are loaded here, so they run (and must pass) in this suite;
      4. its routes are in the OpenAPI document.
    It removes the table, the rows of the registry and the permissions it created.
*/

const ROOT = path.resolve(__dirname, '../..');
const run = newRunId();
const OUT = path.join(ROOT, '.tmp-test', `module-${run}`);
const MIGRATION_ID = Date.now();
const spec = moduleSpec('GenWidget', { fields: 'title:string!,price:number,notes:text?,stock:int,active:boolean,due:date?,extra:json?' });

const supportDir = path.relative(OUT, path.join(ROOT, 'test', 'support')).split(path.sep).join('/');
const files = planModule(spec, { imports: 'relative', supportDir, migrationId: MIGRATION_ID }, 'app');
const written = writeModule(OUT, files);
const byId = Object.fromEntries(files.map(file => [file.id, path.join(OUT, file.file)]));

/** The errors of the TypeScript compiler for [paths], with the options of tsconfig.json. */
function compileErrors(paths: string[]): string[] {
    const configFile = ts.readConfigFile(path.join(ROOT, 'tsconfig.json'), ts.sys.readFile);
    const options = ts.parseJsonConfigFileContent(configFile.config, ts.sys, ROOT).options;
    const program = ts.createProgram(paths, { ...options, noEmit: true });
    return ts.getPreEmitDiagnostics(program)
        .filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error)
        .map(diagnostic => `${diagnostic.file ? path.relative(ROOT, diagnostic.file.fileName) : ''}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`);
}

// The module is registered before anything opens the database: its entity and its migration folder (the
// temporary one, not src/migrations) are loaded by the connection of this file
// eslint-disable-next-line @typescript-eslint/no-var-requires
const generated = require(byId.module)[`${spec.name.charAt(0).toLowerCase()}${spec.name.slice(1)}Module`];
moduleRegistry.register({ ...generated, migrations: [path.dirname(byId.migration)] });

beforeAll(async () => {
    // Out of an earlier crashed run: no rows of the registry, no table
    await cleanRegistry();
});

afterAll(async () => {
    await cleanRegistry();
    fs.rmSync(OUT, { recursive: true, force: true });
});

/** Removes what the generated module leaves in the database: its table, its migration, its module row and its permissions. */
async function cleanRegistry(): Promise<void> {
    if (process.env.TENSHI_TEST_DB_AVAILABLE !== '1') return;
    const ds = await Database.getInstance();
    await ds.query('DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code LIKE ?)', ['gen_widget.%']);
    await ds.query('DELETE FROM permissions WHERE code LIKE ?', ['gen_widget.%']);
    await ds.query('DELETE FROM tenshi_modules WHERE name = ?', [spec.folder]);
    await ds.query('DROP TABLE IF EXISTS `gen_widgets`');
    await ds.query('DELETE FROM tenshi_migrations WHERE name LIKE ?', ['GenWidget%']);
    await Database.closeConnection();
}

describe('e2e: the module generator writes a module that compiles and tests that pass', () => {

    it('writes every file once and never overwrites one', () => {
        expect(written.written).toHaveLength(12);
        expect(written.kept).toEqual([]);
        const again = writeModule(OUT, planModule(spec, { imports: 'relative', supportDir, migrationId: MIGRATION_ID }, 'app'));
        expect(again.written).toEqual([]);
        expect(again.kept).toHaveLength(12);
        // The same migration with another id is the same table: it is not written a second time
        const later = writeModule(OUT, planModule(spec, { imports: 'relative', supportDir, migrationId: MIGRATION_ID + 1 }, 'app'));
        expect(later.written).toEqual([]);
        expect(fs.readdirSync(path.dirname(byId.migration))).toHaveLength(1);
    });

    it('every generated file compiles with the Tenshi of today', () => {
        expect(compileErrors(Object.values(byId))).toEqual([]);
    });

    it('follows the standard: a header block in every file, a rule error in the service, its table in the controller', () => {
        const withoutHeader = Object.values(byId).filter(file => file.endsWith('.ts') && !hasHeaderBlock(fs.readFileSync(file, 'utf8')));
        expect(withoutHeader).toEqual([]);
        const service = fs.readFileSync(byId.service, 'utf8');
        expect(service).toContain('export class GenWidgetRuleError extends RuleError<"not_found" | "invalid"> {}');
        const controller = fs.readFileSync(byId.controller, 'utf8');
        expect(controller).toContain('const GEN_WIDGET_RULES: RuleTable = {');
        expect(controller).toContain('return this.answerRules(reqHandler, error, GEN_WIDGET_RULES);');
        expect(controller).not.toContain('generalError');
    });
    it('the entity, the migration and the module say what they should', () => {
        const entity = fs.readFileSync(byId.entity, 'utf8');
        expect(entity).toContain('@Entity("gen_widgets")');
        expect(entity).toContain('@Column({ type: "varchar", length: 255, unique: true })\n  title: string;');
        expect(entity).toContain('notes: string | null;');
        expect(entity).toContain('@Column({ type: "tinyint", default: 0, transformer: booleanTinyint })\n  active: boolean;');
        const migration = fs.readFileSync(byId.migration, 'utf8');
        expect(migration).toContain('CREATE TABLE IF NOT EXISTS `gen_widgets`');
        expect(migration).toContain('UNIQUE INDEX `UQ_gen_widgets_title`');
        expect(generated.name).toBe('genwidget');
        expect(generated.permissions[0].grantTo).toEqual(['admin']);
        expect(generated.auditedActions).toEqual(['genwidget.created', 'genwidget.updated', 'genwidget.deleted']);
    });

    it('the migration runs again without harm, and its permissions are in the catalog', async () => {
        if (process.env.TENSHI_TEST_DB_AVAILABLE !== '1') return;
        // The connection ran it when it started (the module is registered above)
        const ds = await Database.getInstance();
        const [{ total }] = await ds.query("SELECT COUNT(*) AS total FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'gen_widgets'");
        expect(Number(total)).toBe(1);
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const Migration = Object.values<any>(require(byId.migration))[0];
        const queryRunner = ds.createQueryRunner();
        try {
            await new Migration().up(queryRunner);
            await new Migration().up(queryRunner);
        } finally {
            await queryRunner.release();
        }
        const permissions = await ds.query('SELECT code FROM permissions WHERE code LIKE ? ORDER BY code', ['gen_widget.%']);
        expect(permissions.map((row: any) => row.code)).toEqual([
            'gen_widget.create', 'gen_widget.delete', 'gen_widget.get_all', 'gen_widget.get_by_id', 'gen_widget.update',
        ]);
    });

    it('its routes are in the OpenAPI document, with the permissions and the body it declared', async () => {
        const registry = new RouteRegistry();
        registry.claim(spec.folder, generated.routes());
        const document: any = await buildOpenApiDocument({ registry });
        const add = document.paths['/genwidget/add'].post;
        expect(add['x-permission']).toBe('gen_widget.create');
        expect(add.requestBody.content['application/json'].schema.allOf[1].required).toEqual(['title', 'price', 'stock']);
        expect(document.paths['/genwidget/get_all'].get['x-permission']).toBe('gen_widget.get_all');
        expect(Object.keys(document.paths).filter(route => route.startsWith('/genwidget/'))).toHaveLength(9);
        expect(document.components.schemas.GenWidget.properties.title).toEqual({ type: 'string', maxLength: 255 });
        expect(document.components.schemas.GenWidget.properties.price).toEqual({ type: 'number' });
        expect(document.components.schemas.GenWidget.properties.due).toEqual({ type: ['string', 'null'], format: 'date-time' });
        expect(document.tags).toEqual([{ name: 'genwidget', description: 'GenWidget' }]);
    });
});

describe('e2e: a module of an organization (--tenant) compiles too', () => {
    it('writes the tenant column and the tenant entity, and every file compiles', () => {
        const tenantOut = path.join(ROOT, '.tmp-test', `module-tenant-${run}`);
        try {
            const tenantSpec = moduleSpec('GenNote', { tenant: true, folder: 'shop', fields: 'body:text' });
            const tenantSupport = path.relative(tenantOut, path.join(ROOT, 'test', 'support')).split(path.sep).join('/');
            const tenantFiles = planModule(tenantSpec, { imports: 'relative', supportDir: tenantSupport, migrationId: MIGRATION_ID }, 'inline');
            writeModule(tenantOut, tenantFiles);
            expect(fs.readFileSync(path.join(tenantOut, 'src/modules/shop/GenNoteModule.ts'), 'utf8')).toContain('tenantEntities: [{ entity: GenNote, ownedBy: { userColumn: "user_id" } }],');
            expect(compileErrors(tenantFiles.map(file => path.join(tenantOut, file.file)))).toEqual([]);
        } finally {
            fs.rmSync(tenantOut, { recursive: true, force: true });
        }
    });
});

// The tests the generator wrote (they run in this file: the unit one, the integration one and the e2e one)
// eslint-disable-next-line @typescript-eslint/no-var-requires
require(byId.unitTest);
// eslint-disable-next-line @typescript-eslint/no-var-requires
require(byId.integrationTest);
// eslint-disable-next-line @typescript-eslint/no-var-requires
require(byId.e2eTest);
