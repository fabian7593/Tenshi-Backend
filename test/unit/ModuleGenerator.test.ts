import fs from 'fs';
import os from 'os';
import path from 'path';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import {
    CRUD_ACTIONS, IMPORTS_ANCHOR, MEMBER_ACCESS, MODULES_ANCHOR, RESERVED_METRICS, moduleSpec, parseFields, planModule, registerModule, roleModuleOf, tableOf, writeModule,
} from '../../automation/ModuleGenerator';
import { generateModule, parseCommand, USAGE } from '../../automation/GenerateCommand';
import { scopeKeyExpression } from '@TenshiJS/persistance/MigrationHelpers';

/*
    The module generator (automation/ModuleGenerator.ts) and its command (automation/Tenshi.ts): what it
    accepts, what it writes and where it registers the module. That the generated code compiles and its
    tests pass is checked in test/e2e/ModuleGenerator.e2e.test.ts.
*/

describe('parseFields', () => {
    it('reads name:type with ? for optional and ! for unique, in any order', () => {
        expect(parseFields('title:string!, price:number,notes:text?,code:int!?,on:boolean,day:date?,extra:json')).toEqual([
            { name: 'title', type: 'string', nullable: false, unique: true },
            { name: 'price', type: 'number', nullable: false, unique: false },
            { name: 'notes', type: 'text', nullable: true, unique: false },
            { name: 'code', type: 'int', nullable: true, unique: true },
            { name: 'on', type: 'boolean', nullable: false, unique: false },
            { name: 'day', type: 'date', nullable: true, unique: false },
            { name: 'extra', type: 'json', nullable: false, unique: false },
        ]);
        expect(parseFields('')).toEqual([]);
        expect(parseFields(' , ')).toEqual([]);
    });

    it('says what is wrong with a field', () => {
        expect(() => parseFields('title')).toThrow('not written as name:type');
        expect(() => parseFields('Title:string')).toThrow('not written as name:type');
        expect(() => parseFields('title:uuid')).toThrow('the type "uuid"');
        expect(() => parseFields('id:int')).toThrow('written by the generator');
        expect(() => parseFields('tenant_id:string')).toThrow('written by the generator');
        expect(() => parseFields('a:string,a:int')).toThrow('written twice');
        expect(() => parseFields('on:boolean?')).toThrow('cannot be optional');
    });

    it('reads the values of an options field and the list of a list field after "="', () => {
        expect(parseFields('status:options=pending/in_progress/paid,kind:list?=PET_KIND,starts_at:datetime')).toEqual([
            { name: 'status', type: 'options', nullable: false, unique: false, options: ['pending', 'in_progress', 'paid'] },
            { name: 'kind', type: 'list', nullable: true, unique: false, list: 'PET_KIND' },
            { name: 'starts_at', type: 'datetime', nullable: false, unique: false },
        ]);
        expect(() => parseFields('status:options')).toThrow('needs from 2 to 50 values');
        expect(() => parseFields('status:options=paid')).toThrow('needs from 2 to 50 values');
        expect(() => parseFields('status:options=Paid/no')).toThrow('has the value "Paid"');
        expect(() => parseFields('status:options=paid/paid')).toThrow('the same value twice');
        expect(() => parseFields('kind:list')).toThrow('needs the type of its list');
        expect(() => parseFields('kind:list=pet')).toThrow('needs the type of its list');
        expect(() => parseFields('title:string=10')).toThrow('only options and list have something after the type');
    });
});

describe('moduleSpec and the names', () => {
    it('fills the defaults: a folder named like the entity and one field "name"', () => {
        expect(moduleSpec('Order')).toEqual({ name: 'Order', folder: 'order', tenant: false, fields: [{ name: 'name', type: 'string', nullable: false, unique: false }] });
        const spec = moduleSpec('ProductCategory', { tenant: true, folder: 'shop', fields: 'title:string' });
        expect(spec).toMatchObject({ folder: 'shop', tenant: true, fields: [{ name: 'title' }] });
        expect(tableOf(spec)).toBe('product_categories');
        expect(roleModuleOf(spec)).toBe('PRODUCT_CATEGORY');
        expect(tableOf(moduleSpec('Box'))).toBe('boxes');
        expect(tableOf(moduleSpec('Day'))).toBe('days');
        expect(tableOf(moduleSpec('Bus'))).toBe('buses');
    });

    it('refuses a name, a folder or fields that cannot work', () => {
        expect(() => moduleSpec('order')).toThrow('PascalCase');
        expect(() => moduleSpec('')).toThrow('PascalCase');
        expect(() => moduleSpec(undefined as any)).toThrow('PascalCase');
        expect(() => moduleSpec('Order', { folder: 'Shop Shop' })).toThrow('--folder');
        expect(() => moduleSpec('Order', { fields: ' , ' })).toThrow('no field');
    });
});

describe('planModule', () => {
    const plain = planModule(moduleSpec('Order', { fields: 'title:string!,price:number,notes:text?,active:boolean' }), { imports: 'alias', migrationId: 1795478409999 });
    const text = (id: string, files = plain) => files.find(file => file.id === id)!.content;

    it('plans the twelve files in the folders of Tenshi', () => {
        expect(plain.map(file => file.file)).toEqual([
            'src/entity/Order.ts', 'src/migrations/order/1795478409999-Order.ts', 'src/modules/order/dtos/OrderDTO.ts',
            'src/modules/order/validations/OrderValidations.ts', 'src/modules/order/repositories/OrderRepository.ts',
            'src/modules/order/services/OrderService.ts', 'src/modules/order/controllers/OrderController.ts',
            'src/modules/order/routers/OrderRoutes.ts', 'src/modules/order/OrderModule.ts',
            'test/unit/Order.test.ts', 'test/integration/Order.test.ts', 'test/e2e/Order.e2e.test.ts',
        ]);
    });

    it('writes the entity and an idempotent migration from the fields', () => {
        expect(text('entity')).toContain('@Entity("orders")');
        expect(text('entity')).toContain('@Column({ type: "varchar", length: 255 })\n  title: string;');
        expect(text('entity')).toContain('@Index("UQ_orders_title", ["scope_key", "title"], { unique: true })');
        expect(text('entity')).toContain('@Column({ type: "double" })\n  price: number;');
        expect(text('entity')).toContain('@Column({ type: "text", nullable: true, default: null })\n  notes: string | null;');
        expect(text('entity')).not.toContain('tenant_id');
        const migration = text('migration');
        expect(migration).toContain('export class Order1795478409999 implements MigrationInterface');
        expect(migration).toContain('CREATE TABLE IF NOT EXISTS `orders`');
        expect(migration).toContain('"`title` varchar(255) NOT NULL, "');
        expect(migration).toContain('"`notes` text NULL, "');
        expect(migration).toContain("`active` tinyint NOT NULL DEFAULT '0'");
        expect(migration).toContain('await uniquePerOwner(queryRunner, "orders", "app", "UQ_orders_title", ["title"]);');
        expect(migration).not.toContain('tenant');
        expect(migration).toContain('DROP TABLE IF EXISTS `orders`');
    });

    it('imports with the aliases of src/, and the generic classes in the style of Tenshi', () => {
        expect(text('routes')).toContain('import OrderController from "@modules/order/controllers/OrderController";');
        expect(text('routes')).toContain('import { requiredBodyList } from "@modules/order/validations/OrderValidations";');
        expect(text('routes')).toContain('super(new OrderController(), "/order");');
        expect(text('routes')).toContain('.setRequiredFiles(requiredBodyList(req), [');
        expect(text('routes')).not.toContain('GenericController,');
        expect(text('controller')).toContain('super(Order, new OrderRepository(), new OrderService());');
        expect(text('repository')).toContain('extends GenericRepository');
        expect(text('service')).toContain('extends GenericService');
        expect(text('validations')).toContain('req.body.title,\n        req.body.price');
        expect(text('validations')).not.toContain('req.body.notes');
        expect(text('validations')).not.toContain('req.body.active');
        expect(text('integrationTest')).toContain('from "../support/testEnv"');
        expect(text('e2eTest')).toContain('app = await createApp();');
    });

    it('declares the module: permissions with grantTo, audited actions and its migration folder', () => {
        const module = text('module');
        expect(module).toContain('export const orderModule = defineModule({');
        expect(module).toContain('name: "order"');
        expect(module).toContain('migrations: [appModuleMigrationsDir("order")]');
        for (const action of CRUD_ACTIONS) expect(module).toContain(`module: "ORDER", actions: ["${action}"], description: "Manage Order", scope: "platform", grantTo: ["admin"],`);
        expect(module).toContain('auditedActions: ["order.created", "order.updated", "order.deleted"]');
        expect(module).not.toContain('tenantEntities');
    });

    it('2.1s: writes the name and description of each permission in the active languages; the ones nobody translated are marked', () => {
        const config = ConfigManager.getInstance().getConfig();
        const before = config.PREFERENCES.LANGUAGES;
        try {
            config.PREFERENCES.LANGUAGES = ['en', 'es', 'ja'];
            const spec = { ...moduleSpec('ProductCategory'), labels: { es: 'categorías de productos' } };
            const module = text('module', planModule(spec, { imports: 'alias', migrationId: 1 }));
            expect(module).toContain('en: { name: "See product categories", description: "See the list of product categories." },');
            expect(module).toContain('es: { name: "Ver categorías de productos", description: "Ver la lista de categorías de productos." },');
            // Japanese is on and has no label: the English text, marked
            expect(module).toContain('// TODO translate\n                ja: { name: "See product categories", description: "See the list of product categories." },');
            expect(module.match(/TODO translate/g)).toHaveLength(CRUD_ACTIONS.length);
            // Portuguese and Chinese are off in this project
            expect(module).not.toMatch(/"pt-BR"|"zh-CN"/);
            // A SaaS in English alone has nothing to translate
            config.PREFERENCES.LANGUAGES = ['en'];
            expect(text('module', planModule(moduleSpec('Order'), { imports: 'alias', migrationId: 1 }))).not.toContain('TODO translate');
        } finally {
            config.PREFERENCES.LANGUAGES = before;
        }
    });

    it('--tenant adds the column, its index, the tenant entity of the module and the owner of the organization', () => {
        const tenant = planModule(moduleSpec('Note', { tenant: true, fields: 'text:text' }), { imports: 'alias', migrationId: 1 });
        expect(text('entity', tenant)).toContain('tenant_id: string | null;');
        expect(text('entity', tenant)).toContain('@Index("IDX_notes_tenant", ["tenant_id"])');
        expect(text('migration', tenant)).toContain('`tenant_id` varchar(36) NULL');
        expect(text('migration', tenant)).toContain('INDEX `IDX_notes_tenant` (`tenant_id`)');
        expect(text('module', tenant)).toContain('tenantEntities: [{ entity: Note, ownedBy: { userColumn: "user_id" } }],');
        expect(text('module', tenant)).toContain('scope: "organization", grantTo: ["admin", "owner"]');
    });

    /** Who gets each action of the CRUD in the module file: { CREATE: '["admin", "owner"]', GET_ALL: '["admin", "owner"], grantMembers: true' } */
    const grantsOf = (options: Parameters<typeof moduleSpec>[1]) => {
        const module = text('module', planModule(moduleSpec('Note', options), { imports: 'alias', migrationId: 1 }));
        return Object.fromEntries(CRUD_ACTIONS.map(action => [action, new RegExp(`actions: \\["${action}"\\], .*?grantTo: (.*),\\n`).exec(module)![1]]));
    };

    it('memberAccess: a member of the company sees the table (the default), and changes or deletes only when the spec says it', () => {
        const [team, members] = ['["admin", "owner"]', '["admin", "owner"], grantMembers: true'];
        const read = { CREATE: team, UPDATE: team, DELETE: team, GET_BY_ID: members, GET_ALL: members };
        expect(grantsOf({ tenant: true })).toEqual(read);
        expect(grantsOf({ tenant: true, memberAccess: 'read' })).toEqual(read);
        expect(grantsOf({ tenant: true, memberAccess: 'none' })).toEqual({ ...read, GET_BY_ID: team, GET_ALL: team });
        expect(grantsOf({ tenant: true, memberAccess: 'edit' })).toEqual({ ...read, CREATE: members, UPDATE: members });
        expect(grantsOf({ tenant: true, memberAccess: 'full' })).toEqual({ CREATE: members, UPDATE: members, DELETE: members, GET_BY_ID: members, GET_ALL: members });
        // "client" in grantTo would open the rows of everybody in an application without companies: never in a table of a company
        for (const memberAccess of MEMBER_ACCESS) expect(Object.values(grantsOf({ tenant: true, memberAccess })).join()).not.toContain('client');
    });

    it('memberAccess in a table without an owner: only the administrator, or every account to read it and nothing more', () => {
        const admin = { CREATE: '["admin"]', UPDATE: '["admin"]', DELETE: '["admin"]', GET_BY_ID: '["admin"]', GET_ALL: '["admin"]' };
        expect(grantsOf({})).toEqual(admin);
        expect(grantsOf({ memberAccess: 'none' })).toEqual(admin);
        expect(grantsOf({ memberAccess: 'read' })).toEqual({ ...admin, GET_BY_ID: '["admin", "client"]', GET_ALL: '["admin", "client"]' });
        for (const memberAccess of ['edit', 'full']) expect(() => moduleSpec('Note', { memberAccess })).toThrow(/--member-access .*would let every account change the rows of everybody/);
        expect(() => moduleSpec('Note', { personal: true, memberAccess: 'read' })).toThrow(/is not for a personal table/);
        expect(() => moduleSpec('Note', { tenant: true, memberAccess: 'write' })).toThrow('--member-access must be one of none, read, edit, full (it is "write")');
    });

    it('planLimit: the two routes that create count their rows, and the module names the limit', () => {
        const limited = planModule(moduleSpec('Order', { tenant: true, planLimit: 'orders_per_month' }), { imports: 'alias', migrationId: 1 });
        const routes = text('routes', limited);
        const block = (path: string) => routes.slice(routes.indexOf(`/${path}\``), routes.indexOf('.build()', routes.indexOf(`/${path}\``)));
        for (const path of ['add', 'add_multiple']) expect(block(path)).toMatch(/\.isValidateRole\("ORDER"\)\n +\.spendQuota\("orders_per_month"\)/);
        expect(routes.match(/spendQuota/g)).toHaveLength(2);
        // What a month allows is not given back by deleting
        expect(routes).not.toContain('returnQuota');
        expect(text('module', limited)).toContain('planLimits: [\n        {\n            metric: "orders_per_month",');
        expect(text('module', limited)).toContain('en: { name: "Orders", description: "How many orders can be created each month." },');
        expect(text('unitTest', limited)).toContain('expect.objectContaining({ metric: "orders_per_month" })');
        // Without it nothing of this is written
        const free = planModule(moduleSpec('Order', { tenant: true }), { imports: 'alias', migrationId: 1 });
        for (const id of ['module', 'routes', 'unitTest']) expect(text(id, free)).not.toMatch(/spendQuota|returnQuota|planLimits/);
    });

    it('planLimit without a period: how many can exist, so deleting one gives its place back', () => {
        const brand = planModule(moduleSpec('Brand', { personal: true, planLimit: 'brands' }), { imports: 'alias', migrationId: 1 });
        const routes = text('routes', brand);
        expect(routes.match(/\.spendQuota\("brands"\)/g)).toHaveLength(2);
        expect(routes.match(/\.returnQuota\("brands"\)/g)).toHaveLength(2);
        expect(routes.slice(routes.indexOf('/delete`'), routes.indexOf('/add_multiple`'))).toContain('.returnQuota("brands")');
        expect(routes.slice(routes.indexOf('/delete_multiple`'))).toContain('.returnQuota("brands")');
        expect(text('module', brand)).toContain('How many brands there can be at the same time.');
        expect(() => moduleSpec('Brand', { planLimit: 'my brands' })).toThrow('--plan-limit must be a name like orders_per_month');
        expect(() => moduleSpec('Brand', { planLimit: 'members' })).toThrow('--plan-limit "members" is a limit Tenshi counts itself: use another name');
    });

    it('the limits Tenshi counts itself are all reserved (only its example is free)', () => {
        const builtin = path.resolve(__dirname, '../../tenshi/builtin');
        const files = fs.readdirSync(builtin).flatMap(folder => fs.readdirSync(path.join(builtin, folder)).map(name => path.join(builtin, folder, name)))
            .filter(file => /Module\.ts$/.test(file) && fs.readFileSync(file, 'utf8').includes('planLimits'));
        const declared: string[] = files.flatMap(file => Object.values(require(file)) as any[]).flatMap(module => (module?.planLimits ?? []).map((limit: any) => limit.metric));
        expect(declared.length).toBeGreaterThan(5);
        expect([...RESERVED_METRICS, 'exports_per_month'].sort()).toEqual([...new Set(declared)].sort());
    });

    it('--personal: a client has the five permissions for its own rows, and the routes say whose a row is', () => {
        const personal = planModule(moduleSpec('Habit', { personal: true, fields: 'title:string' }), { imports: 'alias', migrationId: 1 });
        expect(text('module', personal)).toContain('personalEntities: [Habit],');
        expect(text('module', personal).match(/grantTo: \["admin"\], grantOwn: \["client"\]/g)).toHaveLength(5);
        expect(text('entity', personal)).toContain('@Index("IDX_habits_user", ["user_id"])');
        expect(text('entity', personal)).toContain('The person the row belongs to');
        expect(text('migration', personal)).toContain('INDEX `IDX_habits_user` (`user_id`)');
        // Every route that checks a role says it too: one without it would refuse (or show) the rows of everybody
        const routes = text('routes', personal);
        expect(routes.match(/\.isValidateRole\(/g)!.length).toBeGreaterThan(4);
        expect(routes.match(/\.setOwnerField\("user_id"\)/g)).toHaveLength(routes.match(/\.isValidateRole\(/g)!.length);
        expect(text('e2eTest', personal)).toContain('each person has their own rows');
        // Without it nothing of this is written
        const shared = planModule(moduleSpec('Habit', { fields: 'title:string' }), { imports: 'alias', migrationId: 1 });
        for (const id of ['module', 'routes', 'entity', 'migration', 'e2eTest']) expect(text(id, shared)).not.toMatch(/personalEntities|grantOwn|setOwnerField|IDX_habits_user|their own rows/);
    });

    it('--personal with --tenant: each member has their own rows, and the owner of the company has all of them', () => {
        const both = planModule(moduleSpec('Habit', { personal: true, tenant: true, fields: 'title:string' }), { imports: 'alias', migrationId: 1 });
        expect(text('module', both)).toContain('grantTo: ["admin", "owner"], grantOwn: ["client"]');
        expect(text('module', both)).toContain('tenantEntities: [{ entity: Habit, ownedBy: { userColumn: "user_id" } }],');
        expect(text('module', both)).toContain('personalEntities: [Habit],');
    });

    it('relative imports (a temporary folder) point to the files and to the support folder of the repository', () => {
        const relative = planModule(moduleSpec('Order'), { imports: 'relative', migrationId: 1, supportDir: '../../test/support' }, 'inline');
        expect(text('controller', relative)).toContain('from "../../../entity/Order"');
        expect(text('controller', relative)).toContain('from "../repositories/OrderRepository"');
        expect(text('module', relative)).toContain('from "./routers/OrderRoutes"');
        expect(text('e2eTest', relative)).toContain('from "../../../../test/support/testEnv"');
        expect(text('e2eTest', relative)).toContain('createApp({ entities: [Order], routes: [new OrderRoutes()] })');
        expect(text('integrationTest', relative)).toContain('from "../../../../test/support/testEnv"');
        // Without the supportDir the default test/support of the same root
        const defaults = planModule(moduleSpec('Order'), { imports: 'relative', migrationId: 1 });
        expect(text('unitTest', defaults)).toContain('from "../../src/entity/Order"');
        expect(text('e2eTest', defaults)).toContain('from "../support/testEnv"');
    });

    it('a unique value is unique inside whoever the row belongs to: the entity and the migration say the same', () => {
        for (const [options, owner, key] of [
            [{}, 'app', "''"], [{ tenant: true }, 'organization', "coalesce(`tenant_id`,'')"], [{ personal: true }, 'person', "coalesce(`user_id`,'')"],
            [{ tenant: true, personal: true }, 'organization_person', "concat(coalesce(`tenant_id`,''),':',coalesce(`user_id`,''))"],
        ] as const) {
            const files = planModule(moduleSpec('Invoice', { ...options, fields: 'number:string!,total:number' }), { imports: 'alias', migrationId: 1 });
            expect(text('entity', files)).toContain(`asExpression: "if(\`is_deleted\`,null,${key})", insert: false, update: false, select: false })\n  scope_key: string | null;`);
            expect(text('migration', files)).toContain(`await uniquePerOwner(queryRunner, "invoices", "${owner}", "UQ_invoices_number", ["number"]);`);
            expect(text('integrationTest', files)).toContain('it("number is not repeated, and a deleted row gives it back"');
            expect(scopeKeyExpression(owner)).toBe(`if(\`is_deleted\`,null,${key})`);
        }
        // Nothing unique: no column, no helper, no test
        const plain = planModule(moduleSpec('Note', { tenant: true, fields: 'body:text' }), { imports: 'alias', migrationId: 1 });
        for (const file of ['entity', 'migration', 'integrationTest']) expect(text(file, plain)).not.toMatch(/scope_key|uniquePerOwner|gives it back/);
    });

    it('a state, a list, a yes or no and a long text cannot be unique: "!" is not "required"', () => {
        for (const field of ['status:options!=new/old', 'kind:list!=PET_KIND', 'active:boolean!']) {
            expect(() => parseFields(field)).toThrow('there would be only one row with each value. A field is already required unless it has "?".');
        }
        for (const field of ['body:text!', 'extra:json!']) expect(() => parseFields(field)).toThrow('is too long for a unique index, use string');
    });

    it('uses Date.now() for the id of the migration unless it is given, and a field without text for the edit test', () => {
        const before = Date.now();
        const files = planModule(moduleSpec('Counter', { fields: 'total:int!' }));
        const id = Number(/\/(\d+)-Counter\.ts$/.exec(files[1].file)![1]);
        expect(id).toBeGreaterThanOrEqual(before);
        expect(text('integrationTest', files)).toContain('it("updates a row (it has no text field to change');
        expect(text('e2eTest', files)).toContain('.send({});');
        // Every field type has a value in the tests
        const every = planModule(moduleSpec('Everything', { fields: 'a:string,b:text,c:int,d:number,e:boolean,f:date,g:json,h:datetime,i:options=new/old,j:list=PET_KIND' }), { imports: 'alias', migrationId: 2 });
        expect(text('unitTest', every)).toContain('c: 11, d: 11.5, e: true, f: "2026-01-31", g: { "key": "value" }, h: "2026-01-31T12:00:00.000Z", i: "new", j: `PET_KIND-${"unit"}`');
        expect(text('migration', every)).toContain('`g` json NOT NULL');
        expect(text('migration', every)).toContain('`d` double NOT NULL');
        expect(text('migration', every)).toContain('`f` date NOT NULL');
        expect(text('migration', every)).toContain('`h` datetime NOT NULL');
        expect(text('migration', every)).toContain('`i` varchar(60) NOT NULL');
        expect(text('migration', every)).toContain('`j` varchar(100) NOT NULL');
        // The fixed values are a constant the rules of the service can use; the entity says what each field accepts
        expect(text('entity', every)).toContain('export const EVERYTHING_I = ["new", "old"] as const;');
        expect(text('entity', every)).toContain('static readonly choices: EntityChoices = { i: EVERYTHING_I, j: udcList("PET_KIND") };');
        expect(text('entity', every)).toContain('  f: string;');
        expect(text('entity', every)).toContain('  h: Date;');
        expect(text('entity', every)).toContain('  i: typeof EVERYTHING_I[number];');
        expect(text('routes', every)).toContain('"f":"day","h":"date","i":"eq","j":"eq"');
        expect(text('module', every)).toContain('dependsOn: ["udc"],');
        expect(text('module', every)).toContain('{ type: "PET_KIND" },');
        // Its tests add an option to the list, and remove it
        expect(text('e2eTest', every)).toContain('.save([{ type: "PET_KIND", code: `PET_KIND-${RUN}`, name: "test" }]);');
        expect(text('integrationTest', every)).toContain('.delete({ code: In([`PET_KIND-${run}`]) });');
        expect(text('entity', every)).toContain('g: any;');
    });
});

describe('writeModule and registerModule', () => {
    let root: string;
    const APP_MODULES = `import { a } from './a';\n${IMPORTS_ANCHOR}\n\nexport const APP_MODULES = [\n    a,\n    ${MODULES_ANCHOR}\n];\n`;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-generator-'));
        fs.mkdirSync(path.join(root, 'src'), { recursive: true });
        fs.writeFileSync(path.join(root, 'src', 'appModules.ts'), APP_MODULES);
    });

    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    it('writes the files and keeps the ones that exist, also the migration with another id', () => {
        const files = planModule(moduleSpec('Order'), { imports: 'alias', migrationId: 10 });
        const first = writeModule(root, files);
        expect(first.written).toHaveLength(12);
        expect(fs.readFileSync(path.join(root, 'src/entity/Order.ts'), 'utf8')).toContain('export class Order');
        fs.writeFileSync(path.join(root, 'src/entity/Order.ts'), 'mine');
        const again = writeModule(root, planModule(moduleSpec('Order'), { imports: 'alias', migrationId: 11 }));
        expect(again).toEqual({ written: [], kept: expect.arrayContaining(['src/entity/Order.ts', 'src/migrations/order/11-Order.ts']) });
        expect(fs.readFileSync(path.join(root, 'src/entity/Order.ts'), 'utf8')).toBe('mine');
        expect(fs.readdirSync(path.join(root, 'src/migrations/order'))).toEqual(['10-Order.ts']);
    });

    it('registers the module in APP_MODULES once, with the end of line of the file', () => {
        const file = path.join(root, 'src', 'appModules.ts');
        expect(registerModule(file, moduleSpec('Order'))).toBe(true);
        expect(fs.readFileSync(file, 'utf8')).toBe(
            `import { a } from './a';\nimport { orderModule } from '@modules/order/OrderModule';\n${IMPORTS_ANCHOR}\n\nexport const APP_MODULES = [\n    a,\n    orderModule,\n    ${MODULES_ANCHOR}\n];\n`);
        expect(registerModule(file, moduleSpec('Order'))).toBe(false);
        expect(registerModule(file, moduleSpec('Invoice', { folder: 'billing_docs' }))).toBe(true);
        expect(fs.readFileSync(file, 'utf8')).toContain("import { invoiceModule } from '@modules/billing_docs/InvoiceModule';");

        fs.writeFileSync(file, APP_MODULES.replace(/\n/g, '\r\n'));
        expect(registerModule(file, moduleSpec('Line'))).toBe(true);
        expect(fs.readFileSync(file, 'utf8')).toContain("'@modules/line/LineModule';\r\n" + IMPORTS_ANCHOR);
    });

    it('asks to add it by hand when the anchors are not in the file', () => {
        const file = path.join(root, 'src', 'appModules.ts');
        fs.writeFileSync(file, 'export const APP_MODULES = [];\n');
        expect(() => registerModule(file, moduleSpec('Order'))).toThrow('add orderModule to APP_MODULES by hand');
    });

    it('generateModule writes, registers and says what it did', () => {
        const lines = generateModule(root, moduleSpec('Order'));
        expect(lines).toHaveLength(15);
        expect(lines[0]).toBe('created src/entity/Order.ts');
        expect(lines[12]).toBe('added Order to APP_MODULES in src/appModules.ts');
        expect(lines[13]).toBe('who sees Order: only the administrator of the application');
        expect(lines[14]).toContain('given once, when the application starts with the new table');
        const again = generateModule(root, moduleSpec('Order'));
        expect(again.filter(line => line.startsWith('kept '))).toHaveLength(12);
        expect(again[12]).toBe('Order is already in APP_MODULES');
    });
});

describe('the command', () => {
    const common = { dryRun: false, contract: true, tests: true };

    it('reads generate module <Name> with its flags', () => {
        expect(parseCommand(['generate', 'module', 'Order'], {})).toEqual({ kind: 'module', name: 'Order', tenant: false, folder: null, fields: null, ...common });
        expect(parseCommand(['generate', 'module', 'Order', '--tenant', '--folder=shop', '--fields=a:string,b:int?', '--no-contract', '--no-tests', '--dry-run'], {}))
            .toEqual({ kind: 'module', name: 'Order', tenant: true, folder: 'shop', fields: 'a:string,b:int?', dryRun: true, contract: false, tests: false });
    });

    it('reads --member-access and --plan-limit of a module and of an entity', () => {
        const extras = { memberAccess: 'edit', planLimit: 'orders_per_month' };
        expect(parseCommand(['generate', 'module', 'Order', '--tenant', '--member-access=edit', '--plan-limit=orders_per_month'], {})).toMatchObject({ kind: 'module', tenant: true, ...extras });
        expect(parseCommand(['generate', 'entity', 'shop', 'Order', '--member-access=edit', '--plan-limit=orders_per_month'], {})).toMatchObject({ kind: 'entity', ...extras });
        expect(parseCommand(['generate', 'module', 'Order'], { npm_config_member_access: 'edit', npm_config_plan_limit: 'orders_per_month' })).toMatchObject(extras);
    });

    it('reads --personal of a module and of an entity', () => {
        expect(parseCommand(['generate', 'module', 'Habit', '--personal'], {})).toMatchObject({ kind: 'module', name: 'Habit', tenant: false, personal: true });
        expect(parseCommand(['generate', 'entity', 'habit', 'Entry', '--personal', '--belongs-to=Habit'], {})).toMatchObject({ kind: 'entity', personal: true, belongsTo: ['Habit'] });
        expect(parseCommand(['generate', 'module', 'Habit'], { npm_config_personal: 'true' })).toMatchObject({ personal: true });
    });

    it('also reads the flags npm keeps for itself (npm_config_*)', () => {
        expect(parseCommand(['generate', 'module', 'Order'], { npm_config_tenant: 'true', npm_config_folder: 'shop', npm_config_fields: 'a:string', npm_config_contract: 'false' }))
            .toEqual({ kind: 'module', name: 'Order', tenant: true, folder: 'shop', fields: 'a:string', dryRun: false, contract: false, tests: true });
        // npm sets a flag without a value to "true": it is not a folder
        expect(parseCommand(['generate', 'module', 'Order'], { npm_config_folder: 'true', npm_config_fields: '' }))
            .toMatchObject({ folder: null, fields: null });
    });

    it('reads generate entity, generate endpoint and generate --spec (with the file after a space or an equals sign)', () => {
        expect(parseCommand(['generate', 'entity', 'shop', 'Tag', '--fields=name:string', '--belongs-to=Shop,Owner:owner_id:optional', '--many-to-many=Item'], {}))
            .toEqual({ kind: 'entity', module: 'shop', name: 'Tag', tenant: false, fields: 'name:string', belongsTo: ['Shop', 'Owner:owner_id:optional'], manyToMany: ['Item'], ...common });
        expect(parseCommand(['generate', 'endpoint', 'shop', 'Tag', 'archive', '--method=POST', '--body=a:int', '--audited', '--grant-to=admin,owner'], {}))
            .toMatchObject({ kind: 'endpoint', module: 'shop', table: 'Tag', name: 'archive', method: 'POST', body: 'a:int', audited: true, grantTo: 'admin,owner', path: null });
        expect(parseCommand(['generate', '--spec', 'a.json', '--dry-run'], {})).toEqual({ kind: 'spec', file: 'a.json', ...common, dryRun: true });
        expect(parseCommand(['generate', '--spec=b.json'], {})).toEqual({ kind: 'spec', file: 'b.json', ...common });
        expect(parseCommand(['generate'], { npm_config_spec: 'c.json' })).toEqual({ kind: 'spec', file: 'c.json', ...common });
    });

    it('answers the usage for anything else', () => {
        for (const args of [[], ['generate'], ['generate', 'module'], ['generate', 'entity', 'Order'], ['generate', 'module', 'A', 'B'], ['build', 'module', 'A'],
            ['generate', 'endpoint', 'a', 'B'], ['generate', 'module', 'A', '--spec', 'x.json']]) {
            expect(() => parseCommand(args, {})).toThrow(USAGE);
        }
    });
});