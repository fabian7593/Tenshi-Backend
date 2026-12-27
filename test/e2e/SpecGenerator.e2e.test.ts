import fs from 'fs';
import path from 'path';
import ts from 'typescript';
import request from 'supertest';
import { MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { RouteRegistry } from '@TenshiJS/openapi/RouteRegistry';
import { buildOpenApiDocument } from '@TenshiJS/openapi/OpenApiBuilder';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { createApp } from '@TenshiJS/app/App';
import { planFeature, writeModule } from '../../automation/ModuleGenerator';
import { parseSpec } from '../../automation/Spec';
import { generate, parseCommand } from '../../automation/GenerateCommand';
import { newRunId } from '../support/testEnv';

/*
    The generator by spec (npm run tenshi generate -- --spec <file>), end to end. It takes the example catalog (three
    tables, a 1-N relation, a N-N relation with its bridge table, an extra endpoint and a permission) with other names,
    writes the module to a folder of .tmp-test (never src/) with relative imports, and checks that:
      1. every generated file compiles with the Tenshi of today;
      2. the migration creates the four tables with their foreign keys (and runs again without harm);
      3. the unit, integration and e2e tests it wrote for the three tables are loaded here, so they run (and pass);
      4. the extra endpoint is in the OpenAPI document, behind its permission, and answers 400 without its fields and a
         general error (its business rule is a TODO) with them;
      5. generate entity and generate endpoint add a table and a route to a module that exists, and the result compiles.
    It removes the tables, the rows of the registry, the permissions and the logs it created.
*/

const ROOT = path.resolve(__dirname, '../..');
const run = newRunId();
const OUT = path.join(ROOT, '.tmp-test', `spec-${run}`);
const EDIT = path.join(ROOT, '.tmp-test', `spec-edit-${run}`);
const MIGRATION_ID = Date.now();
const startedAt = new Date(Date.now() - 5000);
const TABLES = ['gen_product_gen_tags', 'gen_products', 'gen_categories', 'gen_tags'];

/** The example catalog with names nothing else uses (the tables are created in the test database). */
const catalogText = fs.readFileSync(path.join(ROOT, 'automation', 'specs', 'examples', 'catalog.json'), 'utf8')
    .replace(/\bCategory\b/g, 'GenCategory').replace(/\bProduct\b/g, 'GenProduct').replace(/\bTag\b/g, 'GenTag')
    .replace(/"catalog"/g, '"genshop"').replace(/catalog\./g, 'genshop.').replace(/\.\.\/tenshi-spec/, '../../automation/specs/tenshi-spec');
const feature = parseSpec(JSON.parse(catalogText));

const supportDir = path.relative(OUT, path.join(ROOT, 'test', 'support')).split(path.sep).join('/');
const files = planFeature(feature, { imports: 'relative', supportDir, migrationId: MIGRATION_ID }, 'app');
const written = writeModule(OUT, files);
const at = (id: string, table?: string) => path.join(OUT, files.find(file => file.id === id && (table === undefined || file.table === table))!.file);

/** The errors of the TypeScript compiler for [paths], with the options of tsconfig.json (and [extra]). */
function compileErrors(paths: string[], extra: ts.CompilerOptions = {}): string[] {
    const configFile = ts.readConfigFile(path.join(ROOT, 'tsconfig.json'), ts.sys.readFile);
    const options = ts.parseJsonConfigFileContent(configFile.config, ts.sys, ROOT).options;
    const program = ts.createProgram(paths, { ...options, ...extra, noEmit: true });
    return ts.getPreEmitDiagnostics(program)
        .filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error)
        .map(diagnostic => `${diagnostic.file ? path.relative(ROOT, diagnostic.file.fileName) : ''}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`);
}

// The module is registered before anything opens the database: its entities and its migration folder (the temporary one)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const generated = require(at('module'))['genshopModule'];
moduleRegistry.register({ ...generated, migrations: [path.dirname(at('migration'))] });

/** Removes what the generated module leaves in the database: its tables, its migration, its module row and its permissions. */
async function cleanRegistry(): Promise<void> {
    if (process.env.TENSHI_TEST_DB_AVAILABLE !== '1') return;
    const ds = await Database.getInstance();
    for (const pattern of ['gen_category.%', 'gen_product.%', 'gen_tag.%', 'genshop.%']) {
        await ds.query('DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code LIKE ?)', [pattern]);
        await ds.query('DELETE FROM permissions WHERE code LIKE ?', [pattern]);
    }
    await ds.query('DELETE FROM tenshi_modules WHERE name = ?', [feature.folder]);
    for (const table of TABLES) await ds.query(`DROP TABLE IF EXISTS \`${table}\``);
    await ds.query('DELETE FROM tenshi_migrations WHERE name LIKE ?', ['Genshop%']);
    await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
    await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
    await Database.closeConnection();
}

beforeAll(async () => {
    // Out of an earlier crashed run: no rows of the registry, no tables
    await cleanRegistry();
});

afterAll(async () => {
    await cleanRegistry();
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.rmSync(EDIT, { recursive: true, force: true });
});

describe('e2e: a spec with three tables and relations is written as a module that compiles and tests that pass', () => {

    it('writes every file once and never overwrites one', () => {
        // 3 tables x 10 files, the bridge entity, the migration and the module
        expect(written.written).toHaveLength(33);
        expect(written.kept).toEqual([]);
        const again = writeModule(OUT, planFeature(feature, { imports: 'relative', supportDir, migrationId: MIGRATION_ID }, 'app'));
        expect(again.written).toEqual([]);
        expect(again.kept).toHaveLength(33);
        const later = writeModule(OUT, planFeature(feature, { imports: 'relative', supportDir, migrationId: MIGRATION_ID + 1 }, 'app'));
        expect(later.written).toEqual([]);
        expect(fs.readdirSync(path.dirname(at('migration')))).toHaveLength(1);
    });

    it('every generated file compiles with the Tenshi of today', () => {
        expect(compileErrors(files.map(file => path.join(OUT, file.file)))).toEqual([]);
    });

    it('the module declares the three tables, the bridge, the permissions and the audited actions', () => {
        expect(generated.name).toBe('genshop');
        expect(generated.entities.map((entity: any) => entity.name)).toEqual(['GenCategory', 'GenProduct', 'GenTag', 'GenProductGenTag']);
        // One entry per action (2.1s: each one has its own name and description), the extra endpoint and the extra permission too
        const modules = generated.permissions.map((permission: any) => permission.module ?? permission.key);
        expect([...new Set(modules)]).toEqual(['GEN_CATEGORY', 'GEN_PRODUCT', 'GEN_TAG', 'genshop.export']);
        expect(modules.filter((module: string) => module === 'GEN_CATEGORY')).toHaveLength(5);
        expect(modules.filter((module: string) => module === 'GEN_PRODUCT')).toHaveLength(6);
        for (const permission of generated.permissions) expect(permission.texts.en.name).toEqual(expect.any(String));
        expect(generated.auditedActions).toEqual(expect.arrayContaining(['genproduct.adjust_stock', 'genshop.exported', 'gencategory.created']));
    });

    it('the migration creates the tables with their foreign keys, and runs again without harm', async () => {
        if (process.env.TENSHI_TEST_DB_AVAILABLE !== '1') return;
        // The connection ran it when it started (the module is registered above)
        const ds = await Database.getInstance();
        const tables = await ds.query('SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name LIKE ?', ['gen\\_%']);
        expect(tables.map((row: any) => row.name).sort()).toEqual([...TABLES].sort());

        const keys = await ds.query(
            `SELECT k.table_name AS child, k.column_name AS col, k.referenced_table_name AS parent, r.delete_rule AS onDelete
               FROM information_schema.key_column_usage k
               JOIN information_schema.referential_constraints r ON r.constraint_name = k.constraint_name AND r.constraint_schema = k.constraint_schema
              WHERE k.table_schema = DATABASE() AND k.table_name IN (?, ?, ?, ?) AND k.referenced_table_name IS NOT NULL
              ORDER BY k.table_name, k.column_name`, TABLES);
        expect(keys.map((row: any) => [row.child, row.col, row.parent, row.onDelete]).sort()).toEqual([
            ['gen_product_gen_tags', 'gen_product_id', 'gen_products', 'CASCADE'],
            ['gen_product_gen_tags', 'gen_tag_id', 'gen_tags', 'CASCADE'],
            ['gen_products', 'gen_category_id', 'gen_categories', 'RESTRICT'],
        ]);

        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const Migration = Object.values<any>(require(at('migration')))[0];
        const queryRunner = ds.createQueryRunner();
        try {
            await new Migration().up(queryRunner);
            await new Migration().up(queryRunner);
        } finally {
            await queryRunner.release();
        }
        const permissions = await ds.query('SELECT code FROM permissions WHERE code LIKE ? ORDER BY code', ['gen_product.%']);
        expect(permissions.map((row: any) => row.code)).toEqual([
            'gen_product.adjust_stock', 'gen_product.create', 'gen_product.delete', 'gen_product.get_all', 'gen_product.get_by_id', 'gen_product.update',
        ]);
    });

    it('its routes are in the OpenAPI document, the extra one behind its permission', async () => {
        const registry = new RouteRegistry();
        registry.claim(feature.folder, generated.routes());
        const document: any = await buildOpenApiDocument({ registry });
        const adjust = document.paths['/genproduct/adjust_stock'].patch;
        expect(adjust['x-permission']).toBe('gen_product.adjust_stock');
        expect(adjust.requestBody.content['application/json'].schema.required).toEqual(['id', 'delta']);
        expect(document.paths['/gencategory/add'].post['x-permission']).toBe('gen_category.create');
        expect(Object.keys(document.paths).filter(route => route.startsWith('/genproduct/'))).toHaveLength(10);
        expect(document.components.schemas.GenProduct.properties.gen_category_id).toEqual({ type: 'integer', 'x-relation': 'GenCategory' });
    });

    it('the extra endpoint answers 400 without its fields and a general error while its rule is a TODO', async () => {
        if (process.env.TENSHI_TEST_DB_AVAILABLE !== '1') return;
        const config = ConfigManager.getInstance().getConfig();
        const app = await createApp();
        const api = () => request(app);
        const login = await api().post('/auth/login').set('x-api-key', config.SERVER.SECRET_API_KEY)
            .send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD });
        const as = { authorization: `Bearer ${login.body.data.access_token}`, 'x-api-key': config.SERVER.SECRET_API_KEY };
        try {
            expect((await api().patch('/genproduct/adjust_stock').set(as).send({ id: 1 })).status).toBe(400);
            expect((await api().patch('/genproduct/adjust_stock').set(as).send({ id: 1, delta: 2 })).status).toBe(500);
        } finally {
            const ds = await Database.getInstance();
            await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        }
    });
});

describe('e2e: generate entity and generate endpoint edit a module that exists', () => {
    const lines = (text: string) => text.split('\n');

    it('a table with a foreign key and a bridge table, and then an endpoint, compile together', () => {
        fs.mkdirSync(path.join(EDIT, 'src'), { recursive: true });
        // The generated tests import the support folder of the project
        fs.mkdirSync(path.join(EDIT, 'test', 'support'), { recursive: true });
        const support = path.join(ROOT, 'test', 'support', 'testEnv').replace(/\\/g, '/');
        fs.writeFileSync(path.join(EDIT, 'test', 'support', 'testEnv.ts'), `export * from '${support}';\n`);
        fs.writeFileSync(path.join(EDIT, 'src', 'appModules.ts'), 'import { a } from "./a";\n// tenshi:generated-imports\nexport const APP_MODULES = [\n    a,\n    // tenshi:generated-modules\n];\n');
        const spec = path.join(EDIT, 'shop.json');
        fs.writeFileSync(spec, JSON.stringify({
            module: 'editshop',
            tables: [{ name: 'EditItem', fields: ['name:string!'] }],
            endpoints: [{ table: 'EditItem', name: 'archive', body: { id: 'int' } }],
        }));
        generate(EDIT, parseCommand(['generate', '--spec', spec, '--no-contract', '--no-tests'], {}));
        generate(EDIT, parseCommand(['generate', 'entity', 'editshop', 'EditLabel', '--fields=label:string,weight:number?', '--belongs-to=EditItem', '--many-to-many=EditItem', '--no-contract'], {}));
        generate(EDIT, parseCommand(['generate', 'endpoint', 'editshop', 'EditLabel', 'rename', '--method=PUT', '--body=label:string', '--response=label:string', '--audited', '--no-contract'], {}));

        const all = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
            .flatMap(entry => entry.isDirectory() ? all(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
        const generatedFiles = all(EDIT).filter(file => file.endsWith('.ts') && !file.endsWith('appModules.ts'));
        const mapping = (folder: string) => [path.join(EDIT, folder, '*'), path.join(ROOT, folder, '*')];
        expect(compileErrors(generatedFiles, {
            baseUrl: ROOT,
            paths: {
                '@entity/*': [path.join(EDIT, 'src/entity/*'), path.join(ROOT, 'src/entity/*')],
                '@modules/*': mapping('src/modules'),
                '@TenshiJS/*': [path.join(ROOT, 'tenshi/*')],
                'tenshi/*': [path.join(ROOT, 'tenshi/*')],
                '@index/*': [path.join(ROOT, 'src/*')],
                '@data/*': [path.join(ROOT, 'src/data/json/*')],
            },
        })).toEqual([]);

        const moduleText = fs.readFileSync(path.join(EDIT, 'src/modules/editshop/EditshopModule.ts'), 'utf8');
        expect(moduleText).toContain('routes: () => [new EditItemRoutes(), new EditLabelRoutes()],');
        expect(moduleText).toContain('entities: [EditItem, EditLabel, EditLabelEditItem],');
        expect(moduleText).toContain('"editlabel.rename"');
        expect(moduleText).toContain('module: "EDIT_LABEL", actions: ["RENAME"]');
        expect(lines(fs.readFileSync(path.join(EDIT, 'src/modules/editshop/controllers/EditLabelController.ts'), 'utf8')).filter(line => line.includes('async rename'))).toHaveLength(1);
        // Both migrations are there: the module's and the one of the new table
        expect(fs.readdirSync(path.join(EDIT, 'src/migrations/editshop'))).toHaveLength(2);
    });
});

// The tests the generator wrote (they run in this file: the unit, integration and e2e tests of every table)
for (const table of ['GenCategory', 'GenProduct', 'GenTag']) {
    for (const id of ['unitTest', 'integrationTest', 'e2eTest']) {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        require(at(id, table));
    }
}
