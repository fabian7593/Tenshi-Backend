import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { Express } from 'express';
import ts from 'typescript';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { createApp } from '@TenshiJS/app/App';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { RouteRegistry } from '@TenshiJS/openapi/RouteRegistry';
import { buildOpenApiDocument } from '@TenshiJS/openapi/OpenApiBuilder';
import { moduleSpec, planModule, writeModule } from '../../automation/ModuleGenerator';
import { describeWithDb, newRunId } from '../support/testEnv';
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
const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const OUT = path.join(ROOT, '.tmp-test', `module-${run}`);
const MIGRATION_ID = Date.now();
const KIND = 'GEN_WIDGET_KIND';
const spec = moduleSpec('GenWidget', { fields: 'title:string!,price:number,notes:text?,stock:int,active:boolean,due:date?,starts_at:datetime?,status:options=new/used,kind:list=GEN_WIDGET_KIND,extra:json?' });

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
const written_module = require(byId.module)[`${spec.name.charAt(0).toLowerCase()}${spec.name.slice(1)}Module`];
// Its list starts with options, as the "lists" of a spec writes them
const generated = { ...written_module, udcLists: [{ type: KIND, texts: { en: { name: 'Kinds of widget' }, es: { name: 'Tipos de pieza' } }, items: [
    { name: 'Small', translations: { es: { name: 'Pequeña' } } }, { name: 'Medium' }, { name: 'Large' },
] }] };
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
    await ds.query('DELETE FROM units_dynamic_central WHERE type = ?', [KIND]);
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
        expect(entity).toContain('@Index("UQ_gen_widgets_title", ["scope_key", "title"], { unique: true })');
        expect(entity).toContain('notes: string | null;');
        expect(entity).toContain('@Column({ type: "tinyint", default: 0, transformer: booleanTinyint })\n  active: boolean;');
        const migration = fs.readFileSync(byId.migration, 'utf8');
        expect(migration).toContain('CREATE TABLE IF NOT EXISTS `gen_widgets`');
        expect(migration).toContain('"UQ_gen_widgets_title", ["title"]');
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
        expect(add.requestBody.content['application/json'].schema.allOf[1].required).toEqual(['title', 'price', 'stock', 'status', 'kind']);
        expect(document.paths['/genwidget/get_all'].get['x-permission']).toBe('gen_widget.get_all');
        expect(Object.keys(document.paths).filter(route => route.startsWith('/genwidget/'))).toHaveLength(9);
        expect(document.components.schemas.GenWidget.properties.title).toEqual({ type: 'string', maxLength: 255 });
        expect(document.components.schemas.GenWidget.properties.price).toEqual({ type: 'number' });
        expect(document.components.schemas.GenWidget.properties.due).toEqual({ type: ['string', 'null'], format: 'date' });
        expect(document.components.schemas.GenWidget.properties.starts_at).toEqual({ type: ['string', 'null'], format: 'date-time' });
        expect(document.components.schemas.GenWidget.properties.status).toEqual({ type: 'string', maxLength: 60, enum: ['new', 'used'] });
        expect(document.components.schemas.GenWidget.properties.kind).toEqual({ type: 'string', maxLength: 100, 'x-list': KIND });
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

describeWithDb('e2e: the options of a field, from the screen of the lists to the rows', () => {
    let app: Express;
    let token = '';
    const api = () => request(app);
    const as = (language = 'en') => ({ authorization: `Bearer ${token}`, 'x-api-key': config.SERVER.SECRET_API_KEY, 'accept-language': language });
    const options = async (language = 'en') => (await api().get('/udc/options').query({ type: KIND }).set(as(language))).body.data;
    const row = (extra: Record<string, unknown>) => ({ title: `t-${Math.random()}`, price: 1, stock: 1, active: true, status: 'new', kind: `${KIND}_SMALL`, ...extra });
    const add = (extra: Record<string, unknown>) => api().post('/genwidget/add').set(as()).send(row(extra));

    beforeAll(async () => {
        app = await createApp();
        const login = await api().post('/auth/login').set('x-api-key', config.SERVER.SECRET_API_KEY)
            .send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD });
        token = login.body.data.access_token;
    });

    afterAll(async () => { await Database.closeConnection(); });

    it('the list starts with the options of its module, in their order and in the language of who reads', async () => {
        expect(await options()).toEqual([
            { code: `${KIND}_SMALL`, name: 'Small', is_active: true }, { code: `${KIND}_MEDIUM`, name: 'Medium', is_active: true }, { code: `${KIND}_LARGE`, name: 'Large', is_active: true },
        ]);
        expect((await options('es'))[0].name).toBe('Pequeña');
        const lists = (await api().get('/udc/lists').set(as('es'))).body.data;
        expect(lists[0]).toEqual({ type: KIND, name: 'Tipos de pieza', description: null, items: 3, used: true });
        expect(lists.find((list: any) => list.type === 'CATEGORY')).toMatchObject({ used: false });
        // A list no field uses may be internal: a form cannot read it
        expect((await api().get('/udc/options').query({ type: 'CATEGORY' }).set(as())).status).toBe(404);
        expect((await api().get('/udc/options').query({ type: KIND }).set('x-api-key', config.SERVER.SECRET_API_KEY)).status).toBe(401);
    });

    it('an option is added with only its name, translated, moved, renamed, removed and brought back', async () => {
        const post = (body: any) => api().post('/udc/add').set(as()).send(body);
        const added = await post({ type: KIND, name: 'Extra large', translations: { es: { name: 'Extra grande' } } });
        expect(added.status).toBe(200);
        expect(added.body.data).toMatchObject({ code: `${KIND}_EXTRA_LARGE`, position: 4, translations: { es: { name: 'Extra grande' } } });
        // The same words with an accent are another option with the next free code; a name with no Latin letter has one too
        expect((await post({ type: KIND, name: 'Extra lárge' })).body.data.code).toBe(`${KIND}_EXTRA_LARGE_2`);
        const japanese = (await post({ type: KIND, name: '特大' })).body.data;
        expect(japanese.code).toBe(`${KIND}_OPTION`);

        const missing = await post({ name: 'x' });
        expect([missing.status, missing.body.data.errors[0].field]).toEqual([400, 'type']);
        const long = await post({ type: KIND, name: 'x'.repeat(101) });
        expect([long.status, long.body.data.errors[0].field]).toEqual([400, 'name']);
        expect((await post({ type: KIND, name: 'x', translations: { fr: { name: 'x' } } })).status).toBe(400);

        const ids = async () => (await api().get('/udc/get_all').query({ type: KIND, page: 1, size: 50 }).set(as())).body.data.map((unit: any) => unit.id);
        const before = await ids();
        const moved = [added.body.data.id, ...before.filter((id: number) => id !== added.body.data.id)];
        expect((await api().put('/udc/order').set(as()).send({ type: KIND, ids: moved })).status).toBe(200);
        expect(await ids()).toEqual(moved);
        expect((await options())[0].name).toBe('Extra large');
        expect((await api().put('/udc/order').set(as()).send({ type: KIND, ids: [987654321] })).status).toBe(400);

        // Only the language that is sent changes
        await api().put('/udc/edit').query({ id: added.body.data.id }).set(as()).send({ name: 'XL', translations: { ja: { name: '特大サイズ' } } });
        expect((await options('es'))[0].name).toBe('Extra grande');
        expect((await options('ja'))[0].name).toBe('特大サイズ');

        await api().delete('/udc/delete').query({ id: japanese.id }).set(as());
        expect((await options()).find((option: any) => option.code === japanese.code)).toEqual({ code: japanese.code, name: '特大', is_active: false });
        const back = await post({ type: KIND, name: '特大' });
        expect(back.body.data.id).toBe(japanese.id);
        expect((await options()).find((option: any) => option.code === japanese.code).is_active).toBe(true);
    });

    it('a value the field does not accept answers 400 with the field, in every route; what the row had stays valid', async () => {
        const errorOf = (response: any) => [response.status, ...response.body.data.errors.map((error: any) => `${error.field}:${error.code}`)];
        expect(errorOf(await add({ status: 'broken' }))).toEqual([400, 'status:invalid']);
        expect(errorOf(await add({ kind: `${KIND}_HUGE` }))).toEqual([400, 'kind:invalid']);
        expect(errorOf(await add({ kind: `${KIND}_small`, due: '2026-02-30', starts_at: 'tomorrow' })).sort()).toEqual([400, 'due:format', 'kind:invalid', 'starts_at:format']);

        const created = await add({ kind: `${KIND}_LARGE`, due: '2026-05-04' });
        expect(created.status).toBe(200);
        const id = created.body.data.id;
        expect(errorOf(await api().put('/genwidget/edit').query({ id }).set(as()).send({ status: 'broken' }))).toEqual([400, 'status:invalid']);
        // Its option is removed: the row still opens, changes and keeps it, but nobody chooses it again
        const large = (await api().get('/udc/get_all').query({ type: KIND, page: 1, size: 50 }).set(as())).body.data.find((unit: any) => unit.code === `${KIND}_LARGE`);
        await api().delete('/udc/delete').query({ id: large.id }).set(as());
        const edited = await api().put('/genwidget/edit').query({ id }).set(as()).send({ kind: `${KIND}_LARGE`, price: 2 });
        expect([edited.status, edited.body.data.kind]).toEqual([200, `${KIND}_LARGE`]);
        expect(errorOf(await add({ kind: `${KIND}_LARGE` }))).toEqual([400, 'kind:invalid']);
    });

    it('a day is the day that was written, and the list filters by it, by a fixed value and by an option', async () => {
        const birthday = await add({ due: '1990-05-05', status: 'used', kind: `${KIND}_MEDIUM` });
        expect(birthday.body.data.due).toBe('1990-05-05');
        const id = birthday.body.data.id;
        expect((await api().get('/genwidget/get').query({ id }).set(as())).body.data.due).toBe('1990-05-05');
        const found = async (query: Record<string, string>) => (await api().get('/genwidget/get_all').query({ page: 1, size: 50, ...query }).set(as())).body.data.map((item: any) => item.id);
        expect(await found({ due_from: '1990-05-05', due_to: '1990-05-05' })).toEqual([id]);
        expect(await found({ due_to: '1990-05-04' })).toEqual([]);
        expect(await found({ status: 'used', kind: `${KIND}_MEDIUM`, due_from: '1990-01-01', due_to: '1990-12-31' })).toEqual([id]);
        await (await Database.getInstance()).query('DELETE FROM `gen_widgets`');
    });
});
