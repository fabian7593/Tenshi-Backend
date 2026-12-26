import fs from 'fs';
import os from 'os';
import path from 'path';
import {
    CRUD_ACTIONS, EndpointSpec, FeatureSpec, addBridgeToModuleText, addEndpointToModuleText, addEndpointToTexts, addImport, addListsToModuleText, addTableToModuleText, ancestorsOf,
    appendToList, endpointSnippets, insertAtAnchor, moduleImports, orderedTables, planFeature, registerModule, writeModule,
} from '../../automation/ModuleGenerator';
import { parseSpec, readSpecFile } from '../../automation/Spec';
import { Command, GenerateIO, generate, generateFeature, parseCommand, permissionsWithoutScope, runGenerateCommand, specFileOf } from '../../automation/GenerateCommand';

/*
    What the generator writes for a spec with several tables (text level, no database, no compiler: the compiled
    and running version is test/e2e/SpecGenerator.e2e.test.ts), how it edits a module that exists (generate entity
    and generate endpoint) and what the commands print.
*/

const EXAMPLES = path.resolve(__dirname, '../../automation/specs/examples');
const catalog = readSpecFile(path.join(EXAMPLES, 'catalog.json'));
const taskList = readSpecFile(path.join(EXAMPLES, 'task-list.json'));
const plan = planFeature(catalog.feature, { imports: 'alias', migrationId: 1 });
const text = (file: string, files = plan) => files.find(item => item.file === file)!.content;

describe('planFeature for the catalog (3 tables, a 1-N relation, a N-N relation)', () => {
    it('plans the files of every table, the bridge entity, the migration and the module, in the order of Tenshi', () => {
        expect(plan).toHaveLength(33);
        expect(plan.map(file => file.id).slice(0, 5)).toEqual(['entity', 'entity', 'entity', 'bridge', 'migration']);
        expect(plan.slice(-9).map(file => file.id)).toEqual(['unitTest', 'unitTest', 'unitTest', 'integrationTest', 'integrationTest', 'integrationTest', 'e2eTest', 'e2eTest', 'e2eTest']);
        expect(plan.find(file => file.id === 'module')!.file).toBe('src/modules/catalog/CatalogModule.ts');
        expect(plan.find(file => file.id === 'migration')!.file).toBe('src/migrations/catalog/1-Catalog.ts');
        expect(plan.filter(file => file.table === 'Tag')).toHaveLength(10);
    });

    it('writes the foreign key as a column, a relation and a constraint with its ON DELETE', () => {
        const entity = text('src/entity/Product.ts');
        expect(entity).toContain('@Column({ type: "int", unsigned: true })\n  category_id: number;');
        expect(entity).toContain('@ManyToOne(() => Category, { onDelete: "RESTRICT" })\n  @JoinColumn({ name: "category_id" })\n  category?: Category;');
        expect(entity).toContain('import { Category } from "./Category";');
        expect(entity).toContain('@Index("IDX_products_name_price", ["name", "price"])');
        const migration = text('src/migrations/catalog/1-Catalog.ts');
        expect(migration).toContain('"`category_id` int UNSIGNED NOT NULL, "');
        expect(migration).toContain('CONSTRAINT `FK_products_category_id` FOREIGN KEY (`category_id`) REFERENCES `categories` (`id`) ON DELETE RESTRICT');
        expect(migration).toContain('await uniquePerOwner(queryRunner, "products", "app", "UQ_products_sku", ["sku"]);');
        // The parents are created first and dropped last
        expect(migration.indexOf('IF NOT EXISTS `categories`')).toBeLessThan(migration.indexOf('IF NOT EXISTS `products`'));
        expect(migration.indexOf('IF NOT EXISTS `products`')).toBeLessThan(migration.indexOf('IF NOT EXISTS `product_tags`'));
        expect(migration.indexOf('DROP TABLE IF EXISTS `product_tags`')).toBeLessThan(migration.indexOf('DROP TABLE IF EXISTS `categories`'));
        expect(migration).toContain('export class Catalog1 implements MigrationInterface');
    });

    it('writes the bridge table with its two keys, its constraints and its entity', () => {
        const migration = text('src/migrations/catalog/1-Catalog.ts');
        expect(migration).toContain('PRIMARY KEY (`product_id`, `tag_id`)');
        expect(migration).toContain('CONSTRAINT `FK_product_tags_tag_id` FOREIGN KEY (`tag_id`) REFERENCES `tags` (`id`) ON DELETE CASCADE');
        const bridge = text('src/entity/ProductTag.ts');
        expect(bridge).toContain('@Entity("product_tags")');
        expect(bridge).toContain('@PrimaryColumn({ type: "int", unsigned: true })\n  product_id: number;');
        expect(bridge).toContain('@ManyToOne(() => Tag, { onDelete: "CASCADE" })');
    });

    it('declares the three tables, the bridge, their permissions and the audited actions in one module', () => {
        const module = text('src/modules/catalog/CatalogModule.ts');
        expect(module).toContain('routes: () => [new CategoryRoutes(), new ProductRoutes(), new TagRoutes()],');
        expect(module).toContain('entities: [Category, Product, Tag, ProductTag],');
        expect(module).toContain('module: "PRODUCT", actions: ["ADJUST_STOCK"], description: "Product adjustStock: Add or remove units of a product", scope: "platform", grantTo: ["admin"],');
        expect(module).toContain('key: "catalog.export", description: "Export the catalog", grantTo: ["admin"],');
        expect(module).toContain('"product.adjust_stock"');
        expect(module).toContain('"catalog.exported"');
        expect(module).not.toContain('tenantEntities');
    });

    it('writes the skeleton of the extra endpoint in the route, the controller and the service, with its TODO', () => {
        const routes = text('src/modules/catalog/routers/ProductRoutes.ts');
        expect(routes).toContain('// PATCH /product/adjust_stock: Add or remove units of a product');
        expect(routes).toContain('this.describe("patch", `${this.getRouterName()}/adjust_stock`, {');
        expect(routes).toContain('.setRequiredFiles([req.body.id, req.body.delta], ["id","delta"])');
        expect(routes).toContain('.requirePermission("product.adjust_stock")');
        expect(routes).toContain('.transactional()');
        expect(routes).toContain('(this.getController() as ProductController).adjustStock(requestHandler);');
        expect(routes).toContain('// tenshi:endpoints');
        const controller = text('src/modules/catalog/controllers/ProductController.ts');
        expect(controller).toContain('extends ActionController');
        expect(controller).toContain('async adjustStock(reqHandler: RequestHandler)');
        expect(controller).toContain('import { ConstHTTPRequest } from "@TenshiJS/consts/Const";');
        const service = text('src/modules/catalog/services/ProductService.ts');
        expect(service).toContain('TODO: write the business rule of Product.adjustStock here');
        expect(service).toContain('async adjustStock(reqHandler: RequestHandler, input: AdjustStockProductInput, viewer: RequestViewer): Promise<AdjustStockProductResult>');
        expect(service).toContain('throw new Error("Product.adjustStock is not written yet (ProductService.adjustStock)");');
        expect(service).toContain('export interface AdjustStockProductInput {\n    id: number;\n    delta: number;\n}');
        expect(service).toContain('"product.adjust_stock": { id: number | null; changes: Record<string, unknown>; context: EventContext };');
        expect(service).toContain('async notifyAdjustStock(reqHandler: RequestHandler');
        expect(service).toContain('import type { RequestViewer } from "@TenshiJS/generics/Controller/ActionController";');
        expect(text('test/unit/Product.test.ts')).toContain('it.todo("PATCH /product/adjust_stock: write the tests of its business rule (ProductService.adjustStock)");');
        expect(text('test/e2e/Product.e2e.test.ts')).toContain('it("PATCH /product/adjust_stock is behind the token');
    });

    it('creates the rows a table refers to before its own, in the tests', () => {
        const integration = text('test/integration/Product.test.ts');
        expect(integration).toContain('await Database.getInstance([Category, Product]);');
        expect(integration).toContain('parents.Category = row.id;');
        expect(integration).toContain('category_id: parents.Category');
        expect(integration).toContain('for (const row of [...parentRows].reverse())');
        const e2e = text('test/e2e/Product.e2e.test.ts');
        expect(e2e).toContain('const category = await api().post("/category/add")');
        expect(e2e).toContain('parentRows.push({ entity: Category, id: parents.Category });');
    });

    it('does not make parents for a table without foreign keys', () => {
        expect(text('test/integration/Category.test.ts')).not.toContain('parents');
        expect(text('test/e2e/Category.e2e.test.ts')).not.toContain('parentRows');
        expect(text('test/unit/Product.test.ts')).toContain('category_id: 1');
    });

    it('imports with aliases in a real module and with relative paths in a temporary folder', () => {
        const relative = planFeature(catalog.feature, { imports: 'relative', migrationId: 1, supportDir: '../../test/support' });
        expect(text('src/modules/catalog/controllers/ProductController.ts', relative)).toContain('from "../../../entity/Product"');
        expect(text('src/modules/catalog/CatalogModule.ts', relative)).toContain('import ProductRoutes from "./routers/ProductRoutes";');
        expect(text('test/e2e/Product.e2e.test.ts', relative)).toContain('from "../../../../test/support/testEnv"');
        expect(text('src/entity/Product.ts', relative)).toContain('from "./Category"');
        const inline = planFeature(catalog.feature, { imports: 'relative', migrationId: 1 }, 'inline');
        expect(text('test/e2e/Product.e2e.test.ts', inline)).toContain('createApp({ entities: [Category, Product], routes: [new CategoryRoutes(), new ProductRoutes()] })');
        expect(() => moduleImports(catalog.feature, { imports: 'alias' }).table('X', 'unitTest')).toThrow('is not imported');
    });

    it('plans only what it is asked for, with its own migration and without the module file', () => {
        const only = planFeature(catalog.feature, { imports: 'alias', migrationId: 7 }, 'app', { tables: ['Tag'], bridges: [], migrationName: 'Tag' });
        expect(only.map(file => file.file)).toContain('src/migrations/catalog/7-Tag.ts');
        expect(only.some(file => file.id === 'module')).toBe(false);
        expect(only.filter(file => file.table)).toHaveLength(10);
        expect(text('src/migrations/catalog/7-Tag.ts', only)).toContain('The table tags of the module catalog.');
        expect(planFeature(catalog.feature, { imports: 'alias', migrationId: 7 }, 'app', { tables: [], bridges: ['ProductTag'], module: true }).map(file => file.id)).toEqual(['bridge', 'migration', 'module']);
    });

    it('orders the tables parents first and lists the ancestors of a table', () => {
        const [category, product, tag] = catalog.feature.tables;
        expect(orderedTables([product, tag, category]).map(table => table.name)).toEqual(['Category', 'Product', 'Tag']);
        expect(ancestorsOf(catalog.feature, 'Product').map(table => table.name)).toEqual(['Category']);
        expect(ancestorsOf(catalog.feature, 'Category')).toEqual([]);
        expect(ancestorsOf(catalog.feature, 'Nope')).toEqual([]);
        // A table two steps away comes after the one in the middle
        const deep = parseSpec({ module: 'deep', tables: [{ name: 'C', fields: ['c:int'] }, { name: 'B', fields: ['b:int'] }, { name: 'A', fields: ['a:int'] }],
            relations: [{ type: '1-N', parent: 'A', child: 'B' }, { type: '1-N', parent: 'B', child: 'C' }] });
        expect(ancestorsOf(deep, 'C').map(table => table.name)).toEqual(['A', 'B']);
        expect(orderedTables(deep.tables).map(table => table.name)).toEqual(['A', 'B', 'C']);
        const plain = planFeature(deep, { imports: 'alias', migrationId: 1 });
        expect(text('test/integration/C.test.ts', plain)).toContain('parents.A = row.id;');
        expect(text('test/integration/C.test.ts', plain).indexOf('parents.A = row.id')).toBeLessThan(text('test/integration/C.test.ts', plain).indexOf('parents.B = row.id'));
    });

    it('writes tenant tables with their column, their index and the owner in the grants', () => {
        const tenant = parseSpec({ module: 'org', tenant: true, tables: [{ name: 'Note', fields: ['body:text'] }, { name: 'Plain', tenant: false, fields: ['x:int'] }] });
        const files = planFeature(tenant, { imports: 'alias', migrationId: 1 });
        expect(text('src/entity/Note.ts', files)).toContain('tenant_id: string | null;');
        expect(text('src/entity/Plain.ts', files)).not.toContain('tenant_id');
        const module = text('src/modules/org/OrgModule.ts', files);
        expect(module).toContain('tenantEntities: [{ entity: Note, ownedBy: { userColumn: "user_id" } }],');
        expect(module).toContain('module: "NOTE", actions: ["CREATE"], description: "Manage Note", scope: "organization", grantTo: ["admin", "owner"],');
        expect(module).toContain('module: "PLAIN", actions: ["GET_ALL"], description: "Manage Plain", scope: "platform", grantTo: ["admin"],');
        expect(module).toContain('the administrator (and the owner of every organization for the tables of an organization)');
    });
});

describe('the endpoints: every shape', () => {
    const table = taskList.feature.tables[1];
    const base: EndpointSpec = { name: 'report', method: 'GET', path: 'report', action: 'REPORT', grantTo: ['client'], description: '', body: [], response: [], audited: false };

    it('a GET reads the query string, needs no transaction and says nothing about a description it does not have', () => {
        const withQuery = endpointSnippets(table, { ...base, body: [{ name: 'from', type: 'date', nullable: false, unique: false }, { name: 'tag', type: 'string', nullable: true, unique: false }], response: [{ name: 'rows', type: 'json', nullable: false, unique: false }] });
        expect(withQuery.route).toContain('.setRequiredFiles([req.query.from], ["from"])');
        expect(withQuery.route).not.toContain('.transactional()');
        expect(withQuery.route).toContain('query: { from: { type: "string", format: "date" }, tag: { type: "string" } },');
        expect(withQuery.route).toContain('response: { type: "object", required: ["rows"], properties: { rows: {} } },');
        expect(withQuery.action).toContain('reqHandler.getRequest().query');
        expect(withQuery.action).toContain('ConstHTTPRequest.GET_ALL_SUCCESS');
        expect(withQuery.serviceTypes).toContain('export interface ReportTaskInput {\n    from: string;\n    tag?: string;\n}');
        expect(withQuery.event).toBeNull();
        expect(withQuery.serviceMethods).not.toContain('notifyReport');
    });

    it('with no fields the types are empty records, and a DELETE answers DELETE_SUCCESS', () => {
        const none = endpointSnippets(table, { ...base, method: 'DELETE', description: 'Remove all' });
        expect(none.serviceTypes).toContain('export type ReportTaskInput = Record<string, never>;');
        expect(none.serviceTypes).toContain('export type ReportTaskResult = Record<string, never>;');
        expect(none.action).toContain('ConstHTTPRequest.DELETE_SUCCESS');
        expect(none.route).toContain('summary: "Remove all",');
        expect(none.route).not.toContain('body:');
        expect(none.route).not.toContain('.setRequiredFiles');
        expect(endpointSnippets(table, { ...base, name: 'close' }).route).toContain('summary: "Task close",');
    });

    it('adds an endpoint to the texts of a table and refuses a file without its anchor', () => {
        const paths = { routes: 'r.ts', controller: 'c.ts', service: 's.ts', unitTest: 'u.ts', e2eTest: 'e.ts' };
        const texts = { routes: '// tenshi:endpoints', controller: '// tenshi:actions', service: 'interface TenshiEventMap {\n// tenshi:service-types\n// tenshi:service-methods', unitTest: '// tenshi:pending-tests', e2eTest: '// tenshi:e2e-tests' };
        const audited = { ...base, audited: true };
        const done = addEndpointToTexts(texts, table, audited, paths);
        expect(done.service).toContain('"task.report": {');
        expect(done.routes.endsWith('// tenshi:endpoints')).toBe(true);
        for (const key of Object.keys(texts) as Array<keyof typeof texts>) {
            expect(() => addEndpointToTexts({ ...texts, [key]: 'nothing' }, table, audited, paths)).toThrow(/has no "\/\/ tenshi:.*" line/);
        }
        expect(() => addEndpointToTexts({ ...texts, service: '// tenshi:service-types\n// tenshi:service-methods' }, table, audited, paths)).toThrow('has no "interface TenshiEventMap" block');
    });

    it('addImport adds a line after the last import once, and insertAtAnchor says what to write by hand', () => {
        expect(addImport('import a from "a";\nimport b from "b";\n\ncode', 'import c from "c";')).toBe('import a from "a";\nimport b from "b";\nimport c from "c";\n\ncode');
        expect(addImport('import a from "a";\ncode', 'import a from "a";')).toBe('import a from "a";\ncode');
        expect(addImport('code', 'import c from "c";')).toBe('import c from "c";\ncode');
        expect(insertAtAnchor('a\n    // here\nb', '// here', '    new\n', 'f.ts')).toBe('a\n    new\n    // here\nb');
        expect(() => insertAtAnchor('a', '// here', 'new', 'f.ts')).toThrow('f.ts has no "// here" line');
    });
});

describe('editing the lists of a module file', () => {
    it('appendToList: one line stays one line, a list of lines gets a line, an empty list gets the item', () => {
        expect(appendToList('entities: [A, B],', 'entities: [', 'C')).toBe('entities: [A, B, C],');
        expect(appendToList('entities: [],', 'entities: [', 'C')).toBe('entities: [C],');
        expect(appendToList('routes: () => [new A()],', 'routes: () => [', 'new B()')).toBe('routes: () => [new A(), new B()],');
        expect(appendToList('permissions: [\n        { a: 1 },\n    ],', 'permissions: [', '{ b: 2 }')).toBe('permissions: [\n        { a: 1 },\n        { b: 2 },\n    ],');
        expect(appendToList('permissions: [\n        { a: 1 }\n    ],', 'permissions: [', '{ b: 2 }')).toBe('permissions: [\n        { a: 1 },\n        { b: 2 },\n    ],');
        // Brackets inside a text and inside a nested list do not close the list
        expect(appendToList('x: [{ a: "]" , b: [1] }, \'[\', `]`, "a\\"]"]', 'x: [', '3')).toBe('x: [{ a: "]" , b: [1] }, \'[\', `]`, "a\\"]", 3]');
        expect(appendToList('nothing', 'entities: [', 'C')).toBeNull();
        expect(appendToList('entities: [A', 'entities: [', 'C')).toBeNull();
    });

    const feature = taskList.feature;
    const moduleText = text('src/modules/tasks/TasksModule.ts', planFeature(feature, { imports: 'alias', migrationId: 1 }));
    const imports = moduleImports(feature);
    const label = parseSpec({ module: 'tasks', tenant: true, tables: [{ name: 'Label', fields: ['name:string'] }], endpoints: [{ table: 'Label', name: 'rename', audited: true }] }).tables[0];

    it('addListsToModuleText adds the lists once and the module udc to the ones it needs', () => {
        const lists = [{ type: 'PET_KIND', items: [{ en: 'Dog' }] }];
        const next = addListsToModuleText(moduleText, lists);
        expect(next).toContain('dependsOn: ["udc"],');
        expect(next).toContain('udcLists: [');
        expect(next).toContain('{ type: "PET_KIND", items: [');
        expect(addListsToModuleText(next, lists)).toBe(next);
        const more = addListsToModuleText(next, [{ type: 'VISIT_REASON', items: [] }]);
        expect(more.match(/udcLists: \[/g)).toHaveLength(1);
        expect(more).toContain('{ type: "VISIT_REASON" }');
        expect(addListsToModuleText(moduleText, [])).toBe(moduleText);
        expect(addListsToModuleText(moduleText.replace(/(\n {4}entities: \[)/, '\n    dependsOn: ["organizations"],$1'), lists)).toContain('dependsOn: ["organizations", "udc"],');
    });

    it('a limit added to a module that had none gets its list, and a table with a shared limit adds nothing to it', () => {
        const limited = (name: string) => parseSpec({ module: 'tasks', tables: [{ name, fields: ['name:string'], planLimit: 'work_per_day' }] }).tables[0];
        expect(moduleText).not.toContain('planLimits');
        const one = addTableToModuleText(moduleText, limited('Label'), imports, 'M.ts');
        expect(one).toMatch(/entities: \[TaskList, Task, Label\],\n {4}planLimits: \[\n {8}\{\n {12}metric: "work_per_day",/);
        const two = addTableToModuleText(one, limited('Second'), imports, 'M.ts');
        expect(two.split('metric: "work_per_day"')).toHaveLength(2);
    });

    it('a module from before, whose permissions do not say their scope, is told apart: its first table of a company would open them', () => {
        expect(moduleText).toContain('scope: "platform"');
        expect(permissionsWithoutScope(moduleText)).toBe(false);
        const old = moduleText.replace(/ scope: "platform",/g, '');
        expect(old).not.toContain('scope: "');
        expect(permissionsWithoutScope(old)).toBe(true);
        // One that already has tables of the companies does not change with another
        expect(permissionsWithoutScope(addTableToModuleText(old, label, imports, 'M.ts'))).toBe(false);
    });

    it('addTableToModuleText adds the routes, the entity, the permissions, the events and the imports once', () => {
        const next = addTableToModuleText(moduleText, label, imports, 'M.ts');
        expect(next).toContain('routes: () => [new TaskListRoutes(), new TaskRoutes(), new LabelRoutes()],');
        expect(next).toContain('entities: [TaskList, Task, Label],');
        for (const action of CRUD_ACTIONS) expect(next).toContain(`module: "LABEL", actions: ["${action}"], description: "Manage Label", scope: "organization", grantTo: ["admin", "owner"]${action.startsWith('GET') ? ', grantMembers: true' : ''},`);
        expect(next).toContain('module: "LABEL", actions: ["RENAME"]');
        expect(next).toContain('"label.created", "label.updated", "label.deleted", "label.rename"]');
        expect(next).toContain('import LabelRoutes from "@modules/tasks/routers/LabelRoutes";');
        expect(next).toContain('import { Label } from "@entity/Label";');
        // A module with no tenant list gets one after its entities; one that has it gets the entity in it
        expect(next).toMatch(/entities: \[TaskList, Task, Label\],\n {4}tenantEntities: \[\{ entity: Label, ownedBy: \{ userColumn: "user_id" \} \}\],/);
        const again = addTableToModuleText(next, { ...label, name: 'Second' }, imports, 'M.ts');
        expect(again).toContain('tenantEntities: [{ entity: Label, ownedBy: { userColumn: "user_id" } }, { entity: Second, ownedBy: { userColumn: "user_id" } }],');
        expect(addTableToModuleText(moduleText, { ...label, tenant: false }, imports, 'M.ts')).not.toContain('tenantEntities');
        expect(() => addTableToModuleText('export const x = 1;', label, imports, 'M.ts')).toThrow('M.ts has no "routes: () => [" list');
    });

    it('addBridgeToModuleText and addEndpointToModuleText add one item and say what to do by hand when the list is not there', () => {
        const bridge = parseSpec({ module: 'tasks', tables: [{ name: 'A', fields: ['a:int'] }, { name: 'B', fields: ['b:int'] }], relations: [{ type: 'N-N', left: 'A', right: 'B' }] }).bridges[0];
        expect(addBridgeToModuleText(moduleText, bridge, imports, 'M.ts')).toContain('entities: [TaskList, Task, AB],');
        expect(() => addBridgeToModuleText('x', bridge, imports, 'M.ts')).toThrow('M.ts has no "entities: [" list: add AB by hand');
        const endpoint = label.endpoints![0];
        expect(addEndpointToModuleText(moduleText, label, endpoint, 'M.ts')).toContain('module: "LABEL", actions: ["RENAME"]');
        expect(addEndpointToModuleText(moduleText, label, { ...endpoint, audited: false }, 'M.ts')).not.toContain('"label.rename"');
        expect(() => addEndpointToModuleText('x', label, endpoint, 'M.ts')).toThrow('add the permission label.rename by hand');
        expect(() => addEndpointToModuleText('permissions: [],', label, endpoint, 'M.ts')).toThrow('add "label.rename" by hand');
    });
});

describe('writing: dry runs, kept files and the registration', () => {
    let root: string;
    const APP_MODULES = 'import { a } from "./a";\n// tenshi:generated-imports\nexport const APP_MODULES = [\n    a,\n    // tenshi:generated-modules\n];\n';
    const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-plan-'));
        fs.mkdirSync(path.join(root, 'src'), { recursive: true });
        fs.writeFileSync(path.join(root, 'src', 'appModules.ts'), APP_MODULES);
    });

    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    it('a dry run says what it would do and writes nothing, not even the registration', () => {
        const files = planFeature(taskList.feature, { imports: 'alias', migrationId: 1 });
        const result = writeModule(root, files, true);
        expect(result.written).toHaveLength(files.length);
        expect(fs.existsSync(path.join(root, 'src', 'entity'))).toBe(false);
        expect(registerModule(path.join(root, 'src', 'appModules.ts'), taskList.feature, true)).toBe(true);
        expect(read('src/appModules.ts')).toBe(APP_MODULES);
        const lines = generateFeature(root, taskList.feature, true).lines;
        expect(lines[0]).toMatch(/^would create /);
        expect(lines).toContain('would add Tasks to APP_MODULES in src/appModules.ts');
        expect(fs.readdirSync(root)).toEqual(['src']);
    });

    it('generate --spec writes the module, the spec file, and never overwrites anything', () => {
        const spec = path.join(root, 'tasks.json');
        fs.writeFileSync(spec, JSON.stringify(readSpecFile(path.join(EXAMPLES, 'task-list.json')).raw));
        const first = generate(root, parseCommand(['generate', '--spec', spec], {}));
        expect(first.lines).toContain('created src/modules/tasks/TasksModule.ts');
        expect(first.lines).toContain(`created ${specFileOf('tasks')}`);
        expect(first.lines).toContain('added Tasks to APP_MODULES in src/appModules.ts');
        expect(first.tests).toHaveLength(6);
        expect(read('src/appModules.ts')).toContain('import { tasksModule } from \'@modules/tasks/TasksModule\';');
        fs.writeFileSync(path.join(root, 'src/entity/Task.ts'), 'mine');
        const second = generate(root, parseCommand(['generate', '--spec', spec], {}));
        expect(second.lines.filter(line => line.startsWith('kept '))).toHaveLength(first.lines.filter(line => line.startsWith('created ')).length);
        expect(second.tests).toEqual([]);
        expect(second.lines).toContain('Tasks is already in APP_MODULES');
        expect(read('src/entity/Task.ts')).toBe('mine');
    });

    it('generate module writes the spec of its table so entity and endpoint can work on it', () => {
        const result = generate(root, parseCommand(['generate', 'module', 'Order', '--fields=title:string!,note:text?', '--dry-run'], {}));
        expect(result.lines[result.lines.length - 1]).toBe(`would create ${specFileOf('order')}`);
        expect(fs.existsSync(path.join(root, 'src', 'entity'))).toBe(false);
        generate(root, parseCommand(['generate', 'module', 'Order', '--fields=title:string!,note:text?', '--tenant'], {}));
        expect(JSON.parse(read(specFileOf('order')))).toEqual({
            module: 'order', name: 'Order', description: 'Order',
            tables: [{ name: 'Order', tenant: true, memberAccess: 'read', fields: [{ name: 'title', type: 'string', required: true, unique: true }, { name: 'note', type: 'text', required: false, unique: false }] }],
        });
        expect(parseSpec(JSON.parse(read(specFileOf('order')))).tables[0].fields[1].nullable).toBe(true);
    });

    it('generate entity adds a table with its migration, edits the module, and keeps the spec up to date', () => {
        generate(root, parseCommand(['generate', 'module', 'Shop', '--fields=name:string'], {}));
        const before = read('src/modules/shop/ShopModule.ts');
        const dry = generate(root, parseCommand(['generate', 'entity', 'shop', 'Item', '--fields=title:string,size:int?', '--belongs-to=Shop:shop_id:optional', '--many-to-many=Shop', '--dry-run'], {}));
        expect(dry.lines).toContain('would update src/modules/shop/ShopModule.ts (entity, routes, permissions and audited actions)');
        expect(read('src/modules/shop/ShopModule.ts')).toBe(before);
        expect(fs.existsSync(path.join(root, 'src/entity/Item.ts'))).toBe(false);

        const result = generate(root, parseCommand(['generate', 'entity', 'shop', 'Item', '--fields=title:string,size:int?', '--belongs-to=Shop:shop_id:optional', '--many-to-many=Shop'], {}));
        expect(result.lines).toContain('created src/entity/Item.ts');
        expect(result.lines).toContain('created src/entity/ItemShop.ts');
        expect(result.lines).toContain(`updated ${specFileOf('shop')}`);
        expect(result.tests).toEqual(['test/unit/Item.test.ts', 'test/integration/Item.test.ts', 'test/e2e/Item.e2e.test.ts']);
        const moduleText = read('src/modules/shop/ShopModule.ts');
        expect(moduleText).toContain('routes: () => [new ShopRoutes(), new ItemRoutes()],');
        expect(moduleText).toContain('entities: [Shop, Item, ItemShop],');
        expect(read('src/entity/Item.ts')).toContain('@ManyToOne(() => Shop, { onDelete: "SET NULL", nullable: true })');
        const migrations = fs.readdirSync(path.join(root, 'src/migrations/shop')).sort();
        expect(migrations).toHaveLength(2);
        expect(migrations.some(name => name.endsWith('-Item.ts'))).toBe(true);
        const migration = read(`src/migrations/shop/${migrations.find(name => name.endsWith('-Item.ts'))}`);
        expect(migration).toContain('`shop_id` int UNSIGNED NULL');
        expect(migration).toContain('IF NOT EXISTS `item_shops`');
        expect(migration).not.toContain('IF NOT EXISTS `shops`');
        expect(JSON.parse(read(specFileOf('shop'))).tables.map((table: any) => table.name)).toEqual(['Shop', 'Item']);
        // The test of the new table makes the Shop it belongs to first
        expect(read('test/integration/Item.test.ts')).toContain('parents.Shop = row.id;');

        expect(() => generate(root, parseCommand(['generate', 'entity', 'shop', 'Item'], {}))).toThrow('already has the table Item');
        expect(() => generate(root, parseCommand(['generate', 'entity', 'nope', 'Item'], {}))).toThrow('There is no src/modules/nope/module.spec.json');
        expect(() => generate(root, parseCommand(['generate', 'entity', 'shop', 'Other', '--belongs-to=Missing'], {}))).toThrow('relations[2].parent');
    });

    it('says who sees each table and what is left to do with its limit, and keeps both in the spec', () => {
        const made = generate(root, parseCommand(['generate', 'module', 'Shop', '--fields=name:string', '--tenant', '--plan-limit=shops'], {})).lines.join('\n');
        expect(made).toContain('who sees Shop: the Owner and the Admin of the company do everything; a Member sees it and changes nothing (memberAccess: read)');
        expect(made).toContain('the limit shops: how many Shop can exist (deleting one gives its place back). Give it a number in each plan');
        const added = generate(root, parseCommand(['generate', 'entity', 'shop', 'Sale', '--fields=total:number', '--tenant', '--belongs-to=Shop', '--member-access=edit', '--plan-limit=sales_per_month'], {})).lines.join('\n');
        expect(added).toContain('a Member sees it, creates and edits, and does not delete (memberAccess: edit)');
        expect(added).toContain('the limit sales_per_month: how many Sale can be created each month');
        expect(added).not.toContain('who sees Shop');
        expect(added).not.toContain('careful:');
        expect(JSON.parse(read(specFileOf('shop'))).tables.map((table: any) => [table.memberAccess, table.planLimit])).toEqual([['read', 'shops'], ['edit', 'sales_per_month']]);
        // The two limits are in one list of the module, once each
        const module = read('src/modules/shop/ShopModule.ts');
        expect(module.match(/planLimits: \[/g)).toHaveLength(1);
        for (const metric of ['shops', 'sales_per_month']) expect(module.split(`metric: "${metric}"`)).toHaveLength(2);
        expect(read('src/modules/shop/routers/SaleRoutes.ts').match(/spendQuota\("sales_per_month"\)/g)).toHaveLength(2);
        // A table that points to one the members do not see: its forms could not choose a row of it
        const secret = generate(root, parseCommand(['generate', 'entity', 'shop', 'Cost', '--fields=total:number', '--tenant', '--member-access=none'], {})).lines.join('\n');
        expect(secret).toContain('a Member does not see it (memberAccess: none)');
        const detail = generate(root, parseCommand(['generate', 'entity', 'shop', 'CostNote', '--fields=body:text', '--tenant', '--belongs-to=Cost'], {})).lines.join('\n');
        expect(detail).toContain('careful: a Member sees CostNote but not Cost');
        const own = generate(root, parseCommand(['generate', 'entity', 'shop', 'Draft', '--fields=body:text', '--personal'], {})).lines.join('\n');
        expect(own).toContain('who sees Draft: each person only their own rows, and the administrator all of them');
    });

    it('generate endpoint edits the routes, the controller, the service, the tests and the module, and refuses what cannot be', () => {
        generate(root, parseCommand(['generate', 'module', 'Shop', '--fields=name:string'], {}));
        const dry = generate(root, parseCommand(['generate', 'endpoint', 'shop', 'Shop', 'close', '--dry-run', '--body=reason:string?'], {}));
        expect(dry.lines.filter(line => line.startsWith('would update'))).toHaveLength(7);
        expect(read('src/modules/shop/routers/ShopRoutes.ts')).not.toContain('close');
        const result = generate(root, parseCommand(['generate', 'endpoint', 'shop', 'Shop', 'close', '--method=post', '--body=reason:string?', '--response=closed:boolean', '--description=Close the shop', '--audited', '--grant-to=admin,owner', '--path=close_now', '--action=CLOSE_NOW'], {}));
        expect(result.lines).toContain('updated src/modules/shop/ShopModule.ts');
        expect(result.tests).toEqual(['test/unit/Shop.test.ts', 'test/e2e/Shop.e2e.test.ts']);
        expect(read('src/modules/shop/routers/ShopRoutes.ts')).toContain('this.router.post(`${this.getRouterName()}/close_now`');
        expect(read('src/modules/shop/controllers/ShopController.ts')).toContain('async close(reqHandler: RequestHandler)');
        expect(read('src/modules/shop/services/ShopService.ts')).toContain('notifyClose');
        expect(read('src/modules/shop/ShopModule.ts')).toContain('module: "SHOP", actions: ["CLOSE_NOW"], description: "Shop close: Close the shop", scope: "platform", grantTo: ["admin", "owner"],');
        expect(JSON.parse(read(specFileOf('shop'))).endpoints).toEqual([{
            table: 'Shop', name: 'close', method: 'post', path: 'close_now', action: 'CLOSE_NOW', description: 'Close the shop', grantTo: ['admin', 'owner'], audited: true,
            body: { reason: 'string?' }, response: { closed: 'boolean' },
        }]);

        expect(() => generate(root, parseCommand(['generate', 'endpoint', 'shop', 'Shop', 'close'], {}))).toThrow('has two endpoints named "close"');
        expect(() => generate(root, parseCommand(['generate', 'endpoint', 'shop', 'Nope', 'x'], {}))).toThrow('is not a table of the spec');
        expect(() => generate(root, parseCommand(['generate', 'endpoint', 'shop', 'Shop', 'other', '--body=bad'], {}))).toThrow('--body: "bad" is not written as name:type');
        // A file edited by hand that lost its anchor stops the command before anything is written
        fs.writeFileSync(path.join(root, 'src/modules/shop/controllers/ShopController.ts'), 'class X {}');
        const routes = read('src/modules/shop/routers/ShopRoutes.ts');
        expect(() => generate(root, parseCommand(['generate', 'endpoint', 'shop', 'Shop', 'later'], {}))).toThrow('has no "// tenshi:actions" line');
        expect(read('src/modules/shop/routers/ShopRoutes.ts')).toBe(routes);
    });
});

describe('runGenerateCommand: what it prints and what it runs', () => {
    let root: string;
    const calls: string[] = [];
    const io = (overrides: Partial<GenerateIO> = {}): GenerateIO & { out: string[] } => {
        const out: string[] = [];
        return { root, out, log: line => out.push(line), contract: () => { calls.push('contract'); return true; }, tests: (_root, files) => { calls.push(`tests ${files.length}`); return true; }, ...overrides };
    };
    const command = (args: string[]): Command => parseCommand(['generate', ...args], {});

    beforeEach(() => {
        calls.length = 0;
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-run-'));
        fs.mkdirSync(path.join(root, 'src'), { recursive: true });
        fs.writeFileSync(path.join(root, 'src', 'appModules.ts'), 'import { a } from "./a";\n// tenshi:generated-imports\nexport const APP_MODULES = [\n    a,\n    // tenshi:generated-modules\n];\n');
    });

    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    it('a dry run prints the files and runs nothing', async () => {
        const run = io();
        expect(await runGenerateCommand(command(['module', 'Order', '--dry-run']), run)).toBe(0);
        expect(run.out).toContain('\nDry run: nothing was written.');
        expect(calls).toEqual([]);
    });

    it('a field with a list needs the module udc: it is turned on before the tests, and only said in a dry run', async () => {
        const turnOn: GenerateIO['turnOn'] = async (name, dryRun) => { calls.push(`turn on ${name}${dryRun ? ' (dry)' : ''}`); return [`turned on ${name}`]; };
        const run = io({ turnOn });
        expect(await runGenerateCommand(command(['module', 'Pet', '--fields=kind:list=PET_KIND', '--dry-run']), run)).toBe(0);
        expect(await runGenerateCommand(command(['module', 'Pet', '--fields=kind:list=PET_KIND']), run)).toBe(0);
        expect(calls).toEqual(['turn on udc (dry)', 'turn on udc', 'contract', 'tests 3']);
        expect(run.out.filter(line => line === 'turned on udc')).toHaveLength(2);
        // An entity added later needs it too; a table without a list needs nothing
        calls.length = 0;
        expect(await runGenerateCommand(command(['entity', 'pet', 'Visit', '--fields=reason:list=VISIT_REASON', '--no-contract', '--no-tests']), run)).toBe(0);
        expect(await runGenerateCommand(command(['entity', 'pet', 'Note', '--fields=body:text', '--no-contract', '--no-tests']), run)).toBe(0);
        expect(calls).toEqual(['turn on udc']);
    });

    it('writes, runs the contract and the tests, and says what comes next', async () => {
        const run = io();
        expect(await runGenerateCommand(command(['module', 'Order']), run)).toBe(0);
        expect(calls).toEqual(['contract', 'tests 3']);
        expect(run.out.join('\n')).toContain('The generated tests pass');
        expect(run.out[run.out.length - 1]).toContain('npm run setup');
        const endpoint = io();
        expect(await runGenerateCommand(command(['endpoint', 'order', 'Order', 'close']), endpoint)).toBe(0);
        expect(endpoint.out[endpoint.out.length - 1]).toContain('write the business rule where the TODO is');
    });

    it('--no-contract and --no-tests skip them; a failure of either gives exit code 1 and says so', async () => {
        const quiet = io();
        expect(await runGenerateCommand(command(['module', 'Order', '--no-contract', '--no-tests']), quiet)).toBe(0);
        expect(calls).toEqual([]);
        const failing = io({ contract: () => false, tests: () => false });
        expect(await runGenerateCommand(command(['module', 'Invoice']), failing)).toBe(1);
        expect(failing.out.join('\n')).toContain('npm run contract failed');
        expect(failing.out.join('\n')).toContain('did not pass');
        // Nothing to run when every file existed already
        const again = io();
        expect(await runGenerateCommand(command(['module', 'Invoice']), again)).toBe(0);
        expect(again.out.join('\n')).not.toContain('The tests that were written');
    });
});

// A spec of the feature is a plain object: what it keeps stays as the person wrote it
describe('the feature is not changed by planning it', () => {
    it('planning twice gives the same files', () => {
        const feature: FeatureSpec = JSON.parse(JSON.stringify(taskList.feature));
        const first = planFeature(feature, { imports: 'alias', migrationId: 5 });
        expect(planFeature(feature, { imports: 'alias', migrationId: 5 })).toEqual(first);
        expect(feature).toEqual(taskList.feature);
    });
});
