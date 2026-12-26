import fs from 'fs';
import os from 'os';
import path from 'path';
import { RESERVED_ENDPOINT_NAMES, memberAccessOf, planFeature } from '../../automation/ModuleGenerator';
import { SPEC_KEYS, SpecError, parseSpec, readSpecFile } from '../../automation/Spec';
import GenericController from '../../tenshi/generics/Controller/GenericController';
import ActionController from '../../tenshi/generics/Controller/ActionController';
import { SUPPORTED_LANGUAGES } from '../../tenshi/i18n/Languages';

/*
    The spec of a feature (automation/Spec.ts): what it accepts, what it turns into and the mistakes it reports. The
    files it writes are in SpecPlan.test.ts and, compiled and running against the database, in test/e2e/SpecGenerator.e2e.test.ts.
*/

const SPECS = path.resolve(__dirname, '../../automation/specs');
const minimal = (extra: Record<string, unknown> = {}) => ({ module: 'shop', tables: [{ name: 'Item', fields: ['name:string'] }], ...extra });

/** The problems of a spec that is not valid. */
function problemsOf(input: unknown): string[] {
    try {
        parseSpec(input);
    } catch (error) {
        expect(error).toBeInstanceOf(SpecError);
        return (error as SpecError).problems;
    }
    throw new Error('the spec was accepted');
}

describe('parseSpec: what a valid spec becomes', () => {
    it('reads the example of the task list: a table with a foreign key to the other and an audited endpoint', () => {
        const { feature } = readSpecFile(path.join(SPECS, 'examples', 'task-list.json'));
        expect(feature.folder).toBe('tasks');
        expect(feature.name).toBe('Tasks');
        expect(feature.tables.map(table => table.name)).toEqual(['TaskList', 'Task']);
        const task = feature.tables[1];
        expect(task.fields.map(field => field.name)).toEqual(['title', 'done', 'due_date', 'list_id']);
        expect(task.fields[0]).toMatchObject({ type: 'string', nullable: false, index: true });
        expect(task.fields[1]).toMatchObject({ type: 'boolean', nullable: false });
        expect(task.fields[2]).toMatchObject({ type: 'date', nullable: true });
        expect(task.fields[3]).toEqual({ name: 'list_id', type: 'int', nullable: false, unique: false, references: { entity: 'TaskList', onDelete: 'CASCADE' } });
        // 2.1s: the plural noun of the table and the texts of the permission of the endpoint, by language
        expect(task.labels).toEqual({ en: 'tasks', es: 'tareas', 'pt-BR': 'tarefas', 'zh-CN': '任务', ja: 'タスク' });
        const { texts, ...endpoint } = task.endpoints![0];
        expect(task.endpoints).toHaveLength(1);
        expect(texts!.es).toEqual({ name: 'Completar tareas', description: 'Marcar una tarea como hecha.' });
        expect([endpoint]).toEqual([{
            name: 'complete', method: 'POST', path: 'complete', action: 'COMPLETE', grantTo: ['admin'], description: 'Mark a task as done',
            body: [{ name: 'id', type: 'int', nullable: false, unique: false }, { name: 'note', type: 'string', nullable: true, unique: false }],
            response: [{ name: 'id', type: 'int', nullable: false, unique: false }, { name: 'done', type: 'boolean', nullable: false, unique: false }],
            audited: true,
        }]);
    });

    it('reads the example of the catalog: the defaults of a 1-N relation and of a N-N relation, an index and a permission', () => {
        const { feature } = readSpecFile(path.join(SPECS, 'examples', 'catalog.json'));
        expect(feature.tables.map(table => table.name)).toEqual(['Category', 'Product', 'Tag']);
        // The foreign key is named after the parent, and "required" with no onDelete is the safe RESTRICT
        expect(feature.tables[1].fields.find(field => field.references)).toEqual({ name: 'category_id', type: 'int', nullable: false, unique: false, references: { entity: 'Category', onDelete: 'RESTRICT' } });
        expect(feature.tables[1].indexes).toEqual([{ fields: ['name', 'price'], unique: false }]);
        expect(feature.bridges).toEqual([{
            name: 'ProductTag', table: 'product_tags', onDelete: 'CASCADE',
            left: { entity: 'Product', column: 'product_id' }, right: { entity: 'Tag', column: 'tag_id' },
        }]);
        expect(feature.tables[1].endpoints![0]).toMatchObject({ name: 'adjustStock', method: 'PATCH', path: 'adjust_stock', action: 'ADJUST_STOCK' });
        expect(feature.permissions).toEqual([{ key: 'catalog.export', description: 'Export the catalog', grantTo: ['admin'] }]);
        expect(feature.auditedActions).toEqual(['catalog.exported']);
    });

    it('fills the defaults: a name from the module, the tenant of the module in every table, an optional relation that sets null', () => {
        const feature = parseSpec({
            module: 'my-shop', description: 'Mine', tenant: true,
            tables: [{ name: 'A', tenant: false, fields: [{ name: 'x', type: 'int', required: false }] }, { name: 'B', fields: ['y:string!'] }],
            relations: [{ type: '1-N', parent: 'A', child: 'B', required: false }],
            endpoints: [{ table: 'A', name: 'markAll', method: 'get' }],
        });
        expect(feature).toMatchObject({ folder: 'my-shop', name: 'MyShop', description: 'Mine' });
        expect(feature.tables.map(table => table.tenant)).toEqual([false, true]);
        // A table of an organization can point to one that is not (the other way a row could point to another organization)
        expect(feature.tables[1].fields.find(field => field.references)).toMatchObject({ name: 'a_id', nullable: true, references: { onDelete: 'SET NULL' } });
        expect(feature.tables[0].endpoints![0]).toMatchObject({ method: 'GET', path: 'mark_all', action: 'MARK_ALL', grantTo: ['admin'], audited: false, body: [], response: [] });
        // The bridge takes its names from the tables
        const bridge = parseSpec(minimal({ tables: [{ name: 'Item', fields: ['a:string'] }, { name: 'Box', fields: ['b:string'] }], relations: [{ type: 'N-N', left: 'Item', right: 'Box' }] })).bridges[0];
        expect(bridge).toMatchObject({ name: 'ItemBox', table: 'item_boxes', onDelete: 'CASCADE' });
    });

    it('accepts the endpoint body and response as a list, a description, roles, and the permission as module and actions', () => {
        const feature = parseSpec(minimal({
            endpoints: [{ table: 'Item', name: 'ping', method: 'DELETE', path: 'a/b', action: 'PING', grantTo: ['client', 'client'], description: 'Ping', body: ['x:int', 'y:string?'], response: ['ok:boolean'] }],
            permissions: [{ module: 'ITEM', actions: ['AUDIT'] }],
            $schema: './schema.json',
        }));
        expect(feature.tables[0].endpoints![0]).toMatchObject({ method: 'DELETE', path: 'a/b', grantTo: ['client'], body: [{ name: 'x' }, { name: 'y', nullable: true }], response: [{ name: 'ok' }] });
        expect(feature.permissions).toEqual([{ module: 'ITEM', actions: ['AUDIT'], description: '', grantTo: ['admin'] }]);
    });

    it('parses the file it is given: a missing file and a file that is not JSON say so', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-spec-'));
        try {
            expect(() => readSpecFile(path.join(dir, 'none.json'))).toThrow('cannot be read');
            fs.writeFileSync(path.join(dir, 'bad.json'), '{ nope');
            expect(() => readSpecFile(path.join(dir, 'bad.json'))).toThrow('is not valid JSON');
            fs.writeFileSync(path.join(dir, 'ok.json'), JSON.stringify(minimal()));
            expect(readSpecFile(path.join(dir, 'ok.json')).feature.tables).toHaveLength(1);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('parseSpec: the mistakes are reported together, with the key that has each one', () => {
    it('refuses a spec that is not an object, with no module or with no tables', () => {
        expect(problemsOf(null)).toEqual(['must be an object']);
        expect(problemsOf([])).toEqual(['must be an object']);
        expect(problemsOf({})).toEqual(expect.arrayContaining([expect.stringContaining('module: must be the folder of the module'), expect.stringContaining('tables: must be a list')]));
        expect(problemsOf({ module: 'a', tables: [] })).toEqual(['tables: needs at least one table']);
        expect(problemsOf({ module: 'Bad Name', tables: [{ name: 'A', fields: ['a:int'] }] })[0]).toContain('module: must be the folder');
        expect(problemsOf({ ...minimal(), foo: 1, description: 3, tenant: 'yes', name: 'x' })).toEqual(expect.arrayContaining([
            expect.stringContaining('foo: is not a key'), 'description: must be a text', 'tenant: must be true or false', expect.stringContaining('name: must be PascalCase'),
        ]));
    });

    it('names the table, the field and the key of each mistake', () => {
        const problems = problemsOf(minimal({
            tables: [
                { name: 'item', fields: [] },
                { name: 'Item', extra: 1, fields: [
                    { name: 'Bad', type: 'string' }, { name: 'a', type: 'uuid' }, { name: 'b' }, { name: 'id', type: 'int' },
                    { name: 'ok', type: 'boolean', required: false }, { name: 'c', type: 'int', unique: 'yes' }, 'x', 'x:int,y:int', 5, 'a:string', 'a:string',
                ], indexes: [{ fields: [] }, { fields: ['nope'] }, 'x', { fields: [3] }, { fields: ['a'], extra: 1 }] },
            ],
        }));
        expect(problems).toEqual(expect.arrayContaining([
            expect.stringContaining('tables[0].name: must be the class of the entity in PascalCase'),
            'tables[1].extra: is not a key of this object (use name, description, tenant, personal, memberAccess, planLimit, fields, indexes, labels)',
            expect.stringContaining('tables[1].fields[0].name: must be lowercase letters'),
            expect.stringContaining('tables[1].fields[1].type: must be one of string, text, int, number, boolean, date, datetime, options, list, json'),
            expect.stringContaining('tables[1].fields[2].type: is missing'),
            'tables[1].fields[3].name: "id" is written by the generator: use another name',
            'tables[1].fields[4].required: "ok" is a boolean: it is always true or false, it cannot be optional',
            'tables[1].fields[5].unique: must be true, false or "everywhere"',
            expect.stringContaining('tables[1].fields[6]: The field "x" is not written as name:type'),
            'tables[1].fields[7]: write one field per item, as name:type (it has 2)',
            'tables[1].fields[8]: must be an object',
            'tables[1].fields[9]: "a" is written twice',
            'tables[1].fields[10]: "a" is written twice',
            'tables[1].indexes[0].fields: must list the names of the columns of the index',
            'tables[1].indexes[2]: must be an object',
            'tables[1].indexes[3].fields: must list the names of the columns of the index',
            expect.stringContaining('tables[1].indexes[4].extra: is not a key'),
            'table Item indexes[0]: "nope" is not a column of the table',
        ]));
        expect(problemsOf(minimal({ tables: ['x', { name: 'A', fields: 'a:int' }, { name: 'B', fields: ['a:int'], indexes: 'x' }] })))
            .toEqual(expect.arrayContaining(['tables[0]: must be an object', 'tables[1].fields: must be a list', 'tables[2].indexes: must be a list']));
        expect(problemsOf(minimal({ tables: [{ name: 'A', fields: [] }] }))).toEqual(['table A: has no field: write at least one']);
    });

    it('personal: of the module for every table, or of one table; what points to a row of a person must be of a person too', () => {
        const tables = [{ name: 'Deck', fields: ['name:string'] }, { name: 'Card', fields: ['front:string'] }];
        const relations = [{ type: '1-N', parent: 'Deck', child: 'Card' }];
        expect(parseSpec(minimal({ personal: true, tables, relations })).tables.map(table => table.personal)).toEqual([true, true]);
        expect(parseSpec(minimal({ tables })).tables.map(table => table.personal)).toEqual([undefined, undefined]);
        expect(problemsOf(minimal({ tables: [{ ...tables[0], personal: true }, tables[1]], relations }))[0])
            .toContain('Card is not of a person ("personal") but refers to Deck, which is');
        // The other way is fine: a card of a person names a subject everybody shares
        expect(parseSpec(minimal({ tables: [tables[0], { ...tables[1], personal: true }], relations })).tables.map(table => table.personal)).toEqual([undefined, true]);
        // An extra endpoint is for who reaches the rows of its table, unless the spec says another thing
        const review = (extra: object, more: object = {}) => parseSpec(minimal({ tables, relations, ...extra,
            endpoints: [{ table: 'Card', name: 'review', ...more }] })).tables.flatMap(table => table.endpoints ?? []).map(endpoint => endpoint.grantTo);
        expect(review({ personal: true })).toEqual([['admin', 'client']]);
        expect(review({ personal: true, tenant: true })).toEqual([['admin', 'owner', 'client']]);
        expect(review({})).toEqual([['admin']]);
        expect(review({ personal: true }, { grantTo: ['admin'] })).toEqual([['admin']]);
        expect(problemsOf(minimal({ tables, personal: 'yes' }))).toEqual(['personal: must be true or false']);
        // A member who may do it with the rows of the table may do it here too: a GET to who reads, a POST to who edits
        expect(review({ tenant: true })).toEqual([['admin', 'owner']]);
        expect(review({ tenant: true }, { method: 'GET' })).toEqual([['admin', 'owner', 'client']]);
        expect(review({ tenant: true, memberAccess: 'edit' })).toEqual([['admin', 'owner', 'client']]);
        expect(review({ tenant: true, memberAccess: 'edit' }, { method: 'DELETE' })).toEqual([['admin', 'owner']]);
        expect(review({ tenant: true, memberAccess: 'none' }, { method: 'GET' })).toEqual([['admin', 'owner']]);
    });

    it('memberAccess: the one of the module goes to its tables, a table says its own, and the ones that cannot have it keep their default', () => {
        const access = (extra: object, tables: object[]) => parseSpec(minimal({ ...extra, tables: tables.map((table, index) => ({ name: `T${index}`, fields: ['a:int'], ...table })) }))
            .tables.map(table => [table.memberAccess, memberAccessOf(table)]);
        expect(access({ tenant: true }, [{}])).toEqual([[undefined, 'read']]);
        expect(access({ tenant: true, memberAccess: 'edit' }, [{}, { memberAccess: 'none' }, { personal: true }, { tenant: false }]))
            .toEqual([['edit', 'edit'], ['none', 'none'], [undefined, 'none'], [undefined, 'none']]);
        expect(access({}, [{}, { memberAccess: 'read' }])).toEqual([[undefined, 'none'], ['read', 'read']]);
        const wrong = (extra: object, table: object = {}) => problemsOf(minimal({ ...extra, tables: [{ name: 'A', fields: ['a:int'], ...table }] }));
        expect(wrong({ tenant: true }, { memberAccess: 'all' })).toEqual(['tables[0].memberAccess: must be one of none, read, edit, full (it is "all")']);
        expect(wrong({}, { memberAccess: 'full' })).toEqual([expect.stringContaining('tables[0].memberAccess: "full" would let every account change the rows of everybody')]);
        expect(wrong({}, { personal: true, memberAccess: 'read' })).toEqual([expect.stringContaining('tables[0].memberAccess: is not for a personal table')]);
        expect(wrong({ memberAccess: 'write' })[0]).toContain('memberAccess: must be one of none, read, edit, full');
        expect(wrong({ memberAccess: 'edit' })).toEqual([expect.stringContaining('memberAccess: "edit" is for no table of the spec')]);
        expect(wrong({ personal: true, memberAccess: 'read' })).toEqual([expect.stringContaining('memberAccess: "read" is for no table of the spec')]);
    });

    it('planLimit: the name of the limit, with what is wrong in it', () => {
        const table = (planLimit: unknown) => minimal({ tables: [{ name: 'A', fields: ['a:int'], planLimit }] });
        expect(parseSpec(table('orders_per_month')).tables[0].planLimit).toBe('orders_per_month');
        expect(parseSpec(minimal()).tables[0]).not.toHaveProperty('planLimit');
        for (const bad of [5, 'orders per month', '', '1st']) expect(problemsOf(table(bad))).toEqual([expect.stringContaining('tables[0].planLimit: must be a name like orders_per_month')]);
        expect(problemsOf(table('client_workspaces'))).toEqual(['tables[0].planLimit: "client_workspaces" is a limit Tenshi counts itself: use another name']);
    });

    it('refuses relations that cannot work', () => {
        const tables = [{ name: 'A', fields: ['a:int'] }, { name: 'B', fields: ['b:int'] }, { name: 'C', tenant: true, fields: ['c:int'] }];
        const relation = (item: unknown) => problemsOf(minimal({ tables, relations: [item] }));
        expect(relation({ type: 'many', parent: 'A', child: 'B' })).toEqual([expect.stringContaining('relations[0].type: must be "one-to-many" (1-N) or "many-to-many" (N-N)')]);
        expect(relation('x')).toEqual(['relations[0]: must be an object']);
        expect(problemsOf(minimal({ tables, relations: 'x' }))).toEqual(['relations: must be a list']);
        expect(relation({ type: '1-N', parent: 'A', child: 'Z', extra: 1 })).toEqual(expect.arrayContaining([
            expect.stringContaining('relations[0].extra: is not a key'), expect.stringContaining('relations[0].child: must be the name of a table of the spec (A, B, C)'),
        ]));
        expect(relation({ type: '1-N', parent: 'A', child: 'A' })[0]).toContain('A cannot refer to itself');
        expect(relation({ type: '1-N', parent: 'A', child: 'B', required: true, onDelete: 'SET NULL' })).toEqual(['relations[0].onDelete: "SET NULL" needs "required": false (the column must accept null)']);
        expect(relation({ type: '1-N', parent: 'A', child: 'B', onDelete: 'explode' })[0]).toContain('relations[0].onDelete: must be one of CASCADE, SET NULL, RESTRICT');
        expect(relation({ type: '1-N', parent: 'A', child: 'B', field: 'b' })).toEqual(['relations[0].field: B already has a column "b": use another name']);
        expect(relation({ type: '1-N', parent: 'A', child: 'B', field: 'id' })[0]).toContain('already has a column "id"');
        expect(relation({ type: '1-N', parent: 'C', child: 'B' })[0]).toContain('B is not of an organization but refers to C');
        expect(relation({ type: 'N-N', left: 'A', right: 'A' })[0]).toContain('A cannot be related to itself with a bridge table');
        expect(relation({ type: 'N-N', left: 'A', right: 'B', table: 'Bad', name: 'x' })).toEqual(expect.arrayContaining([
            expect.stringContaining('relations[0].table: must be the bridge table in snake_case'), expect.stringContaining('relations[0].name: must be the class of the bridge entity'),
        ]));
        expect(relation({ type: 'N-N', left: 'A', right: 'Z' })[0]).toContain('relations[0].right: must be the name of a table');
        // A circle of tables cannot be created in any order
        const circle = problemsOf(minimal({ tables: tables.slice(0, 2), relations: [{ type: '1-N', parent: 'A', child: 'B' }, { type: '1-N', parent: 'B', child: 'A' }] }));
        expect(circle[0]).toMatch(/the tables refer to each other in a circle: (A -> B -> A|B -> A -> B)/);
    });

    it('refuses endpoints and permissions that cannot work', () => {
        const endpoint = (item: unknown) => problemsOf(minimal({ endpoints: [item] }));
        expect(endpoint({ table: 'Nope', name: 'a' })).toEqual([expect.stringContaining('endpoints[0].table: "Nope" is not a table of the spec (Item)')]);
        expect(endpoint({ table: 'Item', name: 'Bad Name', method: 'TRACE', path: 'A/b', action: 'bad', grantTo: ['root'], description: 3, audited: 'x', foo: 1 })).toEqual(expect.arrayContaining([
            expect.stringContaining('endpoints[0].name: must be a camelCase name'), expect.stringContaining('endpoints[0].method: must be one of GET, POST, PUT, PATCH, DELETE'),
            expect.stringContaining('endpoints[0].path: must be lowercase words'), expect.stringContaining('endpoints[0].action: must be UPPER_SNAKE_CASE'),
            'endpoints[0].grantTo: must be a list with admin, client, owner', 'endpoints[0].description: must be a text', 'endpoints[0].audited: must be true or false',
            expect.stringContaining('endpoints[0].foo: is not a key'),
        ]));
        expect(endpoint({ table: 'Item', name: 'insert' })).toEqual(['endpoints[0].name: "insert" is the name of a function of the generic controller: use another name']);
        expect(endpoint({ table: 'Item', name: 'a', path: 'get_all' })).toEqual(['endpoints[0].path: "get_all" is a route of the CRUD of the table']);
        expect(endpoint({ table: 'Item', name: 'a', action: 'CREATE' })).toEqual(['endpoints[0].action: "CREATE" is an action of the CRUD of the table']);
        expect(endpoint({ table: 'Item', name: 'a', body: { Bad: 'int', ok: 'uuid', fine: 'int', n: 5 } })).toEqual(expect.arrayContaining([
            expect.stringContaining('endpoints[0].body.Bad: must be a field name with its type'), expect.stringContaining('endpoints[0].body.ok: must be a field name'),
        ]));
        expect(endpoint({ table: 'Item', name: 'a', response: ['x:int', 'x:int', 'broken', 7] })).toEqual(expect.arrayContaining([
            'endpoints[0].response[1]: "x" is written twice', expect.stringContaining('endpoints[0].response[2]'), expect.stringContaining('endpoints[0].response[3]'),
        ]));
        expect(endpoint({ table: 'Item', name: 'a', response: 'x' })).toEqual([expect.stringContaining('endpoints[0].response: must be a field name')]);
        expect(endpoint(5)).toEqual(['endpoints[0]: must be an object']);
        expect(problemsOf(minimal({ endpoints: 'x' }))).toEqual(['endpoints: must be a list']);
        expect(problemsOf(minimal({ endpoints: [{ table: 'Item', name: 'a' }, { table: 'Item', name: 'a', path: 'other' }] }))).toEqual(['endpoints: Item has two endpoints named "a"']);
        expect(problemsOf(minimal({ endpoints: [{ table: 'Item', name: 'a' }, { table: 'Item', name: 'b', path: 'a' }] }))).toEqual(['endpoints: Item has two endpoints for POST a']);
        expect(problemsOf(minimal({ endpoints: [{ table: 'Item', name: 'a' }, { table: 'Item', name: 'b', path: 'other', action: 'A' }] }))).toEqual(['endpoints: Item has two endpoints with the action "A"']);

        const permission = (item: unknown) => problemsOf(minimal({ permissions: [item] }));
        expect(permission('x')).toEqual(['permissions[0]: must be an object']);
        expect(permission({ key: 'Bad', description: 1 })).toEqual([expect.stringContaining('permissions[0].key: must be lowercase words split by dots')]);
        expect(permission({ key: 'a.b', module: 'X' })).toEqual(['permissions[0]: use "key" or "module" with "actions", not both']);
        expect(permission({ module: 'x', actions: [] })).toEqual(expect.arrayContaining([expect.stringContaining('permissions[0].module: must be UPPER_SNAKE_CASE'), 'permissions[0].actions: must list actions in UPPER_SNAKE_CASE (APPROVE)']));
        expect(permission({ module: 'X' })).toEqual(['permissions[0].actions: must be a list']);
        expect(permission({ module: 'X', actions: ['ok'] })).toEqual(['permissions[0].actions: must list actions in UPPER_SNAKE_CASE (APPROVE)']);
        expect(problemsOf(minimal({ permissions: 'x' }))).toEqual(['permissions: must be a list']);
        expect(problemsOf(minimal({ auditedActions: ['Bad', 'ok.good', 3] }))).toEqual([
            'auditedActions[0]: must be an action like "task.reopened" (lowercase words split by dots)', 'auditedActions[2]: must be an action like "task.reopened" (lowercase words split by dots)',
        ]);
        expect(problemsOf(minimal({ auditedActions: 'x' }))).toEqual(['auditedActions: must be a list']);
    });

    it('refuses names that collide or are longer than MariaDB takes', () => {
        const same = problemsOf(minimal({ tables: [{ name: 'Item', fields: ['a:int'] }, { name: 'Item', fields: ['a:int'] }] }));
        expect(same).toEqual(expect.arrayContaining(['entity "Item" is used by the table Item and by the table Item']));
        const bridge = problemsOf(minimal({
            tables: [{ name: 'A', fields: ['a:int'] }, { name: 'B', fields: ['a:int'] }],
            relations: [{ type: 'N-N', left: 'A', right: 'B', name: 'A' }],
        }));
        expect(bridge).toEqual(['entity "A" is used by the table A and by the bridge A']);
        const long = `V${'a'.repeat(38)}`;
        const other = `W${'a'.repeat(38)}`;
        const tooLong = problemsOf(minimal({ tables: [{ name: long, fields: [`${'f'.repeat(30)}:string!`] }] }));
        expect(tooLong[0]).toMatch(/is longer than 64 characters/);
        const bridgeLong = problemsOf(minimal({
            tables: [{ name: long, fields: ['a:int'] }, { name: other, fields: ['b:int'] }],
            relations: [{ type: 'N-N', left: long, right: other }],
        }));
        expect(bridgeLong.some(problem => problem.includes('is longer than 64 characters'))).toBe(true);
        const keyed = problemsOf(minimal({ tables: [{ name: long, fields: [{ name: 'f'.repeat(41), type: 'string', index: true }] }] }));
        expect(keyed[0]).toContain('longer than 64');
        const composite = problemsOf(minimal({ tables: [{ name: 'Item', fields: [`${'a'.repeat(30)}:string`, `${'b'.repeat(30)}:string`], indexes: [{ fields: ['a'.repeat(30), 'b'.repeat(30)] }] }] }));
        expect(composite[0]).toContain('longer than 64');
    });
});

describe('the spec and its JSON Schema agree', () => {
    const schema = JSON.parse(fs.readFileSync(path.join(SPECS, 'tenshi-spec.schema.json'), 'utf8'));

    it('lists the same keys', () => {
        const keys = (object: any) => Object.keys(object.properties).sort();
        expect(keys(schema)).toEqual([...SPEC_KEYS.spec].sort());
        expect(keys(schema.definitions.table)).toEqual([...SPEC_KEYS.table].sort());
        expect(keys(schema.definitions.field)).toEqual([...SPEC_KEYS.field].sort());
        expect(keys(schema.definitions.index)).toEqual([...SPEC_KEYS.index].sort());
        expect(keys(schema.definitions.oneToMany)).toEqual([...SPEC_KEYS.oneToMany].sort());
        expect(keys(schema.definitions.manyToMany)).toEqual([...SPEC_KEYS.manyToMany].sort());
        expect(keys(schema.definitions.endpoint)).toEqual([...SPEC_KEYS.endpoint].sort());
        expect(keys(schema.definitions.permission)).toEqual([...SPEC_KEYS.permission].sort());
        expect(keys(schema.definitions.text)).toEqual([...SPEC_KEYS.text].sort());
        expect(keys(schema.definitions.labels)).toEqual([...SUPPORTED_LANGUAGES].sort());
        expect(keys(schema.definitions.texts)).toEqual([...SUPPORTED_LANGUAGES].sort());
    });

    it('2.1s: refuses labels and texts in a language Tenshi does not have, or that do not fit', () => {
        const problems = (item: unknown) => problemsOf(minimal({ permissions: [item] }));
        expect(problems({ key: 'a.b', texts: { fr: { name: 'x', description: 'y' } } })).toEqual([expect.stringMatching(/permissions\[0\]\.texts\.fr: is not a key/)]);
        expect(problems({ key: 'a.b', texts: { es: { name: 'x'.repeat(81) } } })).toEqual([
            expect.stringMatching(/texts\.es\.name: must be a text of up to 80/), expect.stringMatching(/texts\.es\.description: must be a text of up to 500/),
        ]);
        expect(problemsOf(minimal({ tables: [{ name: 'Item', fields: ['a:string'], labels: { es: '' } }] }))).toEqual([expect.stringMatching(/tables\[0\]\.labels\.es: must be the plural noun/)]);
    });

    it('the examples are valid specs and point to the schema', () => {
        for (const file of fs.readdirSync(path.join(SPECS, 'examples'))) {
            const raw = JSON.parse(fs.readFileSync(path.join(SPECS, 'examples', file), 'utf8'));
            expect(() => parseSpec(raw)).not.toThrow();
            expect(fs.existsSync(path.resolve(SPECS, 'examples', raw.$schema))).toBe(true);
        }
    });

    it('the examples hold nothing of a machine, an account or a secret', () => {
        for (const file of [...fs.readdirSync(path.join(SPECS, 'examples')).map(name => path.join(SPECS, 'examples', name)), path.join(SPECS, 'init-answers.example.json')]) {
            const text = fs.readFileSync(file, 'utf8');
            expect(text).not.toMatch(/[A-Z]:\\|\/Users\/|\/home\/|@gmail|@hotmail|password|secret|token/i);
        }
    });
});

describe('the names an endpoint cannot take', () => {
    it('are every function of the generic controllers', () => {
        const names = new Set<string>();
        for (const proto of [GenericController.prototype, ActionController.prototype]) {
            Object.getOwnPropertyNames(proto).forEach(name => names.add(name));
        }
        const missing = [...names].filter(name => !RESERVED_ENDPOINT_NAMES.includes(name));
        expect(missing).toEqual([]);
    });
});

describe('parseSpec: options, lists and days', () => {
    const pets = (extra: Record<string, unknown> = {}, fields: unknown[] = []) => ({
        module: 'pets', tables: [{ name: 'Pet', fields: [
            'name:string', 'birthday:date?', { name: 'status', type: 'options', options: ['home', 'clinic'] }, { name: 'kind', type: 'list', list: 'PET_KIND' }, ...fields,
        ] }], ...extra,
    });

    it('reads the fields, the lists with their first options, and the types of an endpoint', () => {
        const feature = parseSpec(pets({
            lists: [{ type: 'PET_KIND', names: { en: 'Kinds of pet', es: 'Tipos de mascota' }, items: ['Dog', { en: 'Cat', es: 'Gato' }] }],
            endpoints: [{ table: 'Pet', name: 'admit', body: { reason: 'options?=visit/surgery', kind: 'list=PET_KIND' } }],
        }));
        expect(feature.tables[0].fields.slice(1)).toEqual([
            { name: 'birthday', type: 'date', nullable: true, unique: false },
            { name: 'status', type: 'options', nullable: false, unique: false, options: ['home', 'clinic'] },
            { name: 'kind', type: 'list', nullable: false, unique: false, list: 'PET_KIND' },
        ]);
        expect(feature.lists).toEqual([{ type: 'PET_KIND', names: { en: 'Kinds of pet', es: 'Tipos de mascota' }, items: [{ en: 'Dog' }, { en: 'Cat', es: 'Gato' }] }]);
        expect(feature.tables[0].endpoints![0].body).toEqual([
            { name: 'reason', type: 'options', nullable: true, unique: false, options: ['visit', 'surgery'] },
            { name: 'kind', type: 'list', nullable: false, unique: false, list: 'PET_KIND' },
        ]);
        const module = planFeature(feature, { imports: 'alias', migrationId: 1 }).find(file => file.id === 'module')!.content;
        expect(module).toContain('dependsOn: ["udc"],');
        expect(module).toContain('{ type: "PET_KIND", texts: { en: { name: "Kinds of pet" }, es: { name: "Tipos de mascota" } }, items: [');
        expect(module).toContain('{ name: "Cat", translations: { es: { name: "Gato" } } },');
        // A list without a declaration is declared alone: the platform adds its options
        expect(planFeature(parseSpec(pets()), { imports: 'alias', migrationId: 1 }).find(file => file.id === 'module')!.content).toContain('        { type: "PET_KIND" },');
    });

    it('says what is wrong in each one', () => {
        const problems = problemsOf(pets({ lists: [
            { type: 'OTHER', items: [] }, { type: 'pet' }, { type: 'PET_KIND', names: {}, items: ['', 5] }, { type: 'PET_KIND', extra: 1 },
        ] }, [
            { name: 'a', type: 'options' }, { name: 'b', type: 'list', list: 'x' }, { name: 'c', type: 'string', options: ['a', 'b'] }, { name: 'd', type: 'int', list: 'PET_KIND' },
        ]));
        expect(problems).toEqual(expect.arrayContaining([
            expect.stringContaining('tables[0].fields[4].options: needs from 2 to 50 values'),
            expect.stringContaining('tables[0].fields[5].list: needs the type of its list'),
            'tables[0].fields[6].options: is only for a field of the type options',
            'tables[0].fields[7].list: is only for a field of the type list',
            expect.stringContaining('lists[0].type: no field uses OTHER'),
            expect.stringContaining('lists[1].type: must be capital letters'),
            expect.stringContaining('lists[2].names: needs a name'),
            expect.stringContaining('lists[2].items[0].en: must be a name'),
            expect.stringContaining('lists[2].items[1]: must be an object'),
            expect.stringContaining('lists[3].extra: is not a key'),
            'lists[3].type: PET_KIND is written twice',
        ]));
    });
});
