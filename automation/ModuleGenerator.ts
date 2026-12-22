import fs from 'fs';
import path from 'path';
import { EntityField, generateDtoContent, generateRoutesContent, toModuleName } from './Automation';
import { LabelsSpec, PermissionTextsSpec, crudTexts, declaredTexts, permissionTextLines, words } from './PermissionTexts';

/*
    The module generator. Two commands use it:

        npm run tenshi generate module <Name> [--tenant] [--folder=<folder>] [--fields=<fields>]    one table
        npm run tenshi generate -- --spec <file.json>                                                 several tables (automation/Spec.ts)

    It writes a whole module of the application, in the style of Tenshi (routes -> controller ->
    RequestHandlerBuilder -> service -> repository). For every table of the module:

        src/entity/<Name>.ts                               the entity (id, your fields, owner, created/updated date, is_deleted)
        src/modules/<folder>/dtos/<Name>DTO.ts             body -> entity and entity -> answer
        src/modules/<folder>/validations/...               the fields the POST requires
        src/modules/<folder>/repositories/...              the repository (add what is specific to the entity here)
        src/modules/<folder>/services/...                  the service: publishes <name>.created / updated / deleted (audited)
        src/modules/<folder>/controllers/...               the controller (CRUD, plus the actions of the extra endpoints)
        src/modules/<folder>/routers/...                   get, get_all, add, edit, delete, the bulk routes and the extra endpoints
        test/unit, test/integration, test/e2e              the tests of all of it

    and for the whole module:

        src/migrations/<folder>/<id>-<Module>.ts           the migration: every table, its foreign keys and its bridge tables
                                                           (idempotent: CREATE TABLE IF NOT EXISTS)
        src/modules/<folder>/<Module>Module.ts             defineModule: permissions (grantTo, and their names for people in the active
                                                           languages, see PermissionTexts.ts), audited actions, tenant entities
        src/appModules.ts                                  the module is added to APP_MODULES

    The routes are in the OpenAPI document as soon as the module is in APP_MODULES, so the Postman collection and the
    TypeScript client have them after npm run contract (the CLI runs it for you). A file that exists is never overwritten.

    Fields: name:type with the types string, text, int, number, boolean, date and json; a "?" after the type makes
    the field optional (nullable) and a "!" makes it unique:  --fields=title:string!,price:number,notes:text?

    The generated files have anchors (comments "tenshi:..."): npm run tenshi generate entity / endpoint adds new
    tables and routes to a module that exists by writing next to them.
*/

export const FIELD_TYPES = ['string', 'text', 'int', 'number', 'boolean', 'date', 'json'] as const;
export type FieldType = typeof FIELD_TYPES[number];

/** What happens to the rows of a table when the row they refer to is deleted. */
export const ON_DELETE_ACTIONS = ['CASCADE', 'SET NULL', 'RESTRICT'] as const;
export type OnDelete = typeof ON_DELETE_ACTIONS[number];

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type HttpMethod = typeof HTTP_METHODS[number];

/** The field is a foreign key: it holds the id of a row of [entity]. */
export interface ReferenceSpec {
    /** The entity (class) it refers to ("TaskList") */
    entity: string;
    onDelete: OnDelete;
}

/** A field of the entity the generator writes. */
export interface FieldSpec {
    name: string;
    type: FieldType;
    nullable: boolean;
    unique: boolean;
    /** A plain (non unique) index on this column */
    index?: boolean;
    /** Only on an int field: the foreign key */
    references?: ReferenceSpec;
}

/** An index of several columns. */
export interface IndexSpec {
    fields: string[];
    unique: boolean;
    /** Only for the ones the generator adds itself (the tenant index); the others are named from their columns */
    name?: string;
}

/** A route of a table besides the CRUD: the generator writes its skeleton, the business rule is yours (TODO). */
export interface EndpointSpec {
    /** camelCase, the method of the controller and of the service ("complete") */
    name: string;
    method: HttpMethod;
    /** After the route of the table ("complete" -> POST /task/complete) */
    path: string;
    /** The permission action (UPPER_SNAKE_CASE: "COMPLETE" -> the permission "task.complete") */
    action: string;
    grantTo: Array<'admin' | 'client' | 'owner'>;
    description: string;
    /** The fields the request carries (the body; the query string for GET and DELETE) */
    body: FieldSpec[];
    /** The fields of "data" in the answer */
    response: FieldSpec[];
    /** The service publishes "<table>.<name>" (always written to the audit trail) */
    audited: boolean;
    /** The name and description for people of its permission, by language (English is made from the name and the description) */
    texts?: PermissionTextsSpec;
}

/** One table of a module (and the options of `generate module`, which makes a module of one table). */
export interface ModuleSpec {
    /** PascalCase, the class of the entity ("Order") */
    name: string;
    /** The folder of the module under src/modules and src/migrations, and the name in MODULES ("order") */
    folder: string;
    /** The rows belong to an organization (multi-tenant) */
    tenant: boolean;
    fields: FieldSpec[];
    indexes?: IndexSpec[];
    endpoints?: EndpointSpec[];
    /** Its plural noun by language, for the names of its permissions ({ es: "pedidos" }; English comes from the name) */
    labels?: LabelsSpec;
}

/** One side of a bridge table. */
export interface BridgeSide {
    entity: string;
    /** The column of the bridge table ("product_id") */
    column: string;
}

/** The table of a many-to-many relation: one row per pair. */
export interface BridgeSpec {
    /** PascalCase, the class of its entity ("ProductTag") */
    name: string;
    table: string;
    left: BridgeSide;
    right: BridgeSide;
    onDelete: OnDelete;
}

/** A permission of the module that is not the CRUD of a table: { module, actions } or { key }. */
export interface PermissionSpec {
    module?: string;
    actions?: string[];
    key?: string;
    description: string;
    grantTo: Array<'admin' | 'client' | 'owner'>;
    /** Its name and description for people, by language (English is made from the key and the description) */
    texts?: PermissionTextsSpec;
}

/** Everything a module is made of. */
export interface FeatureSpec {
    /** The folder under src/modules and src/migrations, and the name in MODULES ("tasks") */
    folder: string;
    /** PascalCase, the name of its files ("Tasks" -> TasksModule.ts) */
    name: string;
    description: string;
    tables: ModuleSpec[];
    bridges: BridgeSpec[];
    permissions: PermissionSpec[];
    /** More audited actions the code of the module publishes */
    auditedActions: string[];
}

/** The columns the generator writes itself: a field of the same name would collide with them. */
export const RESERVED_FIELDS = ['id', 'created_date', 'updated_date', 'is_deleted', 'user_id', 'tenant_id'];

/** The functions of the CRUD of a table: the permissions of its routes. */
export const CRUD_ACTIONS = ['CREATE', 'UPDATE', 'DELETE', 'GET_BY_ID', 'GET_ALL'] as const;

/** "title:string!,price:number,notes:text?" -> the fields. Throws with what is wrong. */
export function parseFields(text: string): FieldSpec[] {
    const fields: FieldSpec[] = [];
    // Commas, or spaces (PowerShell turns a,b into two words and npm joins them with a space)
    for (const raw of text.split(/[,\s]+/).filter(Boolean)) {
        const match = /^([a-z][a-z0-9_]{0,40}):([a-z]+)([?!]{0,2})$/.exec(raw);
        if (!match) {
            throw new Error(`The field "${raw}" is not written as name:type (types: ${FIELD_TYPES.join(', ')}; "?" optional, "!" unique)`);
        }
        const [, name, type, flags] = match;
        if (!(FIELD_TYPES as readonly string[]).includes(type)) {
            throw new Error(`The field "${name}" has the type "${type}": use one of ${FIELD_TYPES.join(', ')}`);
        }
        if (type === 'boolean' && flags.includes('?')) {
            throw new Error(`The field "${name}" is a boolean: it is always true or false, it cannot be optional`);
        }
        if (RESERVED_FIELDS.includes(name)) {
            throw new Error(`The field "${name}" is written by the generator: use another name`);
        }
        if (fields.some(field => field.name === name)) {
            throw new Error(`The field "${name}" is written twice`);
        }
        fields.push({ name, type: type as FieldType, nullable: flags.includes('?'), unique: flags.includes('!') });
    }
    return fields;
}

export interface ModuleOptions {
    tenant?: boolean;
    folder?: string | null;
    fields?: string | null;
}

/** Checks the name and the options and fills the defaults (a folder named like the entity, one field "name"). */
export function moduleSpec(name: string, options: ModuleOptions = {}): ModuleSpec {
    if (!/^[A-Z][A-Za-z0-9]{0,40}$/.test(name ?? '')) {
        throw new Error('The name of the module is the class of its entity in PascalCase: Order, ProductCategory');
    }
    const folder = options.folder ?? name.toLowerCase();
    if (!/^[a-z][a-z0-9_-]{0,40}$/.test(folder)) {
        throw new Error('--folder must be lowercase letters, digits, _ or - (e.g. --folder=shop)');
    }
    const fields = options.fields ? parseFields(options.fields) : [{ name: 'name', type: 'string' as FieldType, nullable: false, unique: false }];
    if (fields.length === 0) {
        throw new Error('--fields has no field: write at least one (name:string)');
    }
    return { name, folder, tenant: options.tenant === true, fields };
}

/** The module of one table: what `generate module <Name>` writes. */
export function featureOfTable(spec: ModuleSpec): FeatureSpec {
    return { folder: spec.folder, name: spec.name, description: spec.name, tables: [spec], bridges: [], permissions: [], auditedActions: [] };
}

//*************************************** */
//   Names
//*************************************** */

const lowerOf = (name: string) => name.toLowerCase();
const camelOf = (name: string) => name.charAt(0).toLowerCase() + name.slice(1);
export const snakeOf = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
/** "task_lists" / "task-list" -> "TaskLists" */
export const pascalOf = (text: string) => text.split(/[^A-Za-z0-9]+/).filter(Boolean).map(word => word.charAt(0).toUpperCase() + word.slice(1)).join('');

/** The name of the table of status codes of a controller ("TaskList" -> "TASK_LIST_RULES"). */
function rulesConstOf(name: string): string {
    return `${name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase()}_RULES`;
}

/** "order" -> "orders", "category" -> "categories", "box" -> "boxes" */
export function plural(word: string): string {
    if (/[^aeiou]y$/.test(word)) return `${word.slice(0, -1)}ies`;
    if (/(s|x|z|ch|sh)$/.test(word)) return `${word}es`;
    return `${word}s`;
}

/** The table of the entity ("order_lines"). */
export const tableOf = (spec: { name: string }) => plural(snakeOf(spec.name));

/** The permission module of its routes ("ORDER_LINE"). */
export const roleModuleOf = (spec: { name: string }) => toModuleName(spec.name);

/** The permission of an action of a table ("task.complete"): what requirePermission checks. */
export const permissionOf = (spec: { name: string }, action: string) => `${roleModuleOf(spec).toLowerCase()}.${action.toLowerCase()}`;

/** The name of an index or a constraint. MariaDB accepts 64 characters at most (Spec.ts checks it). */
export const indexName = (table: string, fields: string[], unique: boolean) => `${unique ? 'UQ' : 'IDX'}_${table}_${fields.join('_')}`;
export const foreignKeyName = (table: string, field: string) => `FK_${table}_${field}`;

/** The property of the entity that holds the row a foreign key points to ("list_id" -> "list"). */
function relationOf(spec: ModuleSpec, field: FieldSpec): string {
    const base = field.name.replace(/_id$/, '');
    return spec.fields.some(other => other.name === base) || base === field.name ? `${base}_ref` : base;
}

/** The event the service of a table publishes for an audited endpoint ("task.complete"). */
export const endpointEventOf = (table: ModuleSpec, endpoint: EndpointSpec) => `${lowerOf(table.name)}.${snakeOf(endpoint.name)}`;

/** The tables [spec] refers to (its foreign keys), parents first, and not [spec] itself. */
export function ancestorsOf(feature: FeatureSpec, tableName: string): ModuleSpec[] {
    const byName = new Map(feature.tables.map(table => [table.name, table]));
    const seen = new Set<string>([tableName]);
    const result: ModuleSpec[] = [];
    const visit = (name: string) => {
        const table = byName.get(name);
        if (!table) return;
        for (const field of table.fields) {
            if (field.references && !seen.has(field.references.entity)) {
                seen.add(field.references.entity);
                visit(field.references.entity);
            }
        }
        if (name !== tableName) result.push(table);
    };
    visit(tableName);
    return result;
}

/** [tables] with the ones a table refers to before it (the order the migration creates them in). */
export function orderedTables(tables: ModuleSpec[]): ModuleSpec[] {
    const byName = new Map(tables.map(table => [table.name, table]));
    const done = new Set<string>();
    const result: ModuleSpec[] = [];
    const visit = (table: ModuleSpec) => {
        if (done.has(table.name)) return;
        done.add(table.name);
        for (const field of table.fields) {
            const parent = field.references ? byName.get(field.references.entity) : undefined;
            if (parent) visit(parent);
        }
        result.push(table);
    };
    tables.forEach(visit);
    return result;
}

//*************************************** */
//   Where the files go and how they import each other
//*************************************** */

export type FileId = 'entity' | 'bridge' | 'migration' | 'dto' | 'validations' | 'repository' | 'service' | 'controller' | 'routes' | 'module'
    | 'unitTest' | 'integrationTest' | 'e2eTest';

type TableFileId = 'entity' | 'dto' | 'validations' | 'repository' | 'service' | 'controller' | 'routes' | 'unitTest' | 'integrationTest' | 'e2eTest';

export interface GeneratedFile {
    id: FileId;
    /** From the root of the project */
    file: string;
    content: string;
    /** The table (or bridge) it belongs to; none for the migration and the module */
    table?: string;
}

/**
 * How the generated files import each other: "alias" (the aliases of src/, what a real module uses) or
 * "relative" (the files of a temporary folder, for the test of the generator).
 */
export interface Layout {
    imports: 'alias' | 'relative';
    /** The test/support folder the generated tests use, from the root of the files (default test/support) */
    supportDir?: string;
    /** The id of the migration (default Date.now()) */
    migrationId?: number;
}

/** The files of a table, from the root of the project. */
export function tablePaths(feature: { folder: string }, table: { name: string }): Record<TableFileId, string> {
    const module = `src/modules/${feature.folder}`;
    return {
        entity: `src/entity/${table.name}.ts`,
        dto: `${module}/dtos/${table.name}DTO.ts`,
        validations: `${module}/validations/${table.name}Validations.ts`,
        repository: `${module}/repositories/${table.name}Repository.ts`,
        service: `${module}/services/${table.name}Service.ts`,
        controller: `${module}/controllers/${table.name}Controller.ts`,
        routes: `${module}/routers/${table.name}Routes.ts`,
        unitTest: `test/unit/${table.name}.test.ts`,
        integrationTest: `test/integration/${table.name}.test.ts`,
        e2eTest: `test/e2e/${table.name}.e2e.test.ts`,
    };
}

export const modulePathOf = (feature: { folder: string; name: string }) => `src/modules/${feature.folder}/${feature.name}Module.ts`;
export const migrationPathOf = (feature: { folder: string }, id: number, name: string) => `src/migrations/${feature.folder}/${id}-${name}.ts`;

/** The import path from the file [from] to [to] (both from the root of the project, without the extension .ts). */
function relativeImport(from: string, to: string): string {
    // Both paths are from the same root ("../" is allowed: the support folder of the repository is outside a temporary one)
    const base = '/root/root/root/root/root/root/root/root';
    const relative = path.posix.relative(path.posix.dirname(path.posix.join(base, from)), path.posix.join(base, to.replace(/\.ts$/, '')));
    return relative.startsWith('.') ? relative : `./${relative}`;
}

/** How a generated file imports the others (see Layout). */
interface Imports {
    /** The entity, DTO, repository... of a table */
    table(table: string, id: TableFileId): string;
    /** The defineModule of the feature */
    module(): string;
    /** test/support/testEnv */
    support(): string;
}

function importsOf(feature: FeatureSpec, layout: Layout, fromFile: string): Imports {
    const alias = (table: string, id: TableFileId): string => {
        const module = `@modules/${feature.folder}`;
        switch (id) {
            case 'entity': return `@entity/${table}`;
            case 'dto': return `${module}/dtos/${table}DTO`;
            case 'validations': return `${module}/validations/${table}Validations`;
            case 'repository': return `${module}/repositories/${table}Repository`;
            case 'service': return `${module}/services/${table}Service`;
            case 'controller': return `${module}/controllers/${table}Controller`;
            case 'routes': return `${module}/routers/${table}Routes`;
            default: throw new Error(`The test file ${id} is not imported`);
        }
    };
    return {
        table: (table, id) => layout.imports === 'alias' ? alias(table, id) : relativeImport(fromFile, tablePaths(feature, { name: table })[id]),
        module: () => layout.imports === 'alias' ? `@modules/${feature.folder}/${feature.name}Module` : relativeImport(fromFile, modulePathOf(feature)),
        support: () => layout.imports === 'alias' ? '../support/testEnv' : relativeImport(fromFile, `${layout.supportDir ?? 'test/support'}/testEnv`),
    };
}

//*************************************** */
//   The entity and the migration
//*************************************** */

const TS_TYPE: Record<FieldType, string> = { string: 'string', text: 'string', int: 'number', number: 'number', boolean: 'boolean', date: 'Date', json: 'any' };
const SQL_TYPE: Record<FieldType, string> = { string: 'varchar(255)', text: 'text', int: 'int', number: 'double', boolean: "tinyint NOT NULL DEFAULT '0'", date: 'datetime', json: 'json' };
const JSON_SCHEMA_TYPE: Record<FieldType, string> = {
    string: '{ type: "string" }', text: '{ type: "string" }', int: '{ type: "integer" }', number: '{ type: "number" }',
    boolean: '{ type: "boolean" }', date: '{ type: "string", format: "date-time" }', json: '{}',
};

function columnOptions(field: FieldSpec): string {
    const parts: string[] = [];
    switch (field.type) {
        case 'string': parts.push('type: "varchar"', 'length: 255'); break;
        case 'text': parts.push('type: "text"'); break;
        case 'int': parts.push('type: "int"'); if (field.references) parts.push('unsigned: true'); break;
        case 'number': parts.push('type: "double"'); break;
        case 'boolean': parts.push('type: "tinyint"', 'default: 0', 'transformer: booleanTinyint'); break;
        case 'date': parts.push('type: "datetime"'); break;
        case 'json': parts.push('type: "json"'); break;
    }
    if (field.nullable) parts.push('nullable: true', 'default: null');
    if (field.unique) parts.push('unique: true');
    return `{ ${parts.join(', ')} }`;
}

/** The indexes of the table besides the unique fields: the tenant column, the fields with index and the composite ones. */
function plainIndexesOf(spec: ModuleSpec): IndexSpec[] {
    return [
        ...(spec.tenant ? [{ fields: ['tenant_id'], unique: false, name: `IDX_${tableOf(spec)}_tenant` }] : []),
        ...spec.fields.filter(field => field.index && !field.unique).map(field => ({ fields: [field.name], unique: false })),
        ...(spec.indexes ?? []),
    ];
}

function entityContent(spec: ModuleSpec): string {
    const table = tableOf(spec);
    const references = spec.fields.filter(field => field.references);
    const members = spec.fields.map(field => {
        const column = `  @Column(${columnOptions(field)})\n  ${field.name}: ${TS_TYPE[field.type]}${field.nullable ? ' | null' : ''};\n`;
        if (!field.references) return column;
        const options = [`onDelete: "${field.references.onDelete}"`, ...(field.nullable ? ['nullable: true'] : [])].join(', ');
        return `${column}\n  @ManyToOne(() => ${field.references.entity}, { ${options} })\n  @JoinColumn({ name: "${field.name}" })\n  ${relationOf(spec, field)}?: ${field.references.entity};\n`;
    }).join('\n');
    const tenantColumn = spec.tenant
        ? `\n  /** The organization the row belongs to (multi-tenant: GenericRepository fills and filters it) */\n  @Column({ type: "varchar", length: 36, nullable: true, default: null })\n  tenant_id: string | null;\n` : '';
    const indexes = plainIndexesOf(spec).map(index =>
        `@Index("${index.name ?? indexName(table, index.fields, index.unique)}", [${index.fields.map(field => `"${field}"`).join(', ')}]${index.unique ? ', { unique: true }' : ''})\n`).join('');
    const imported = ['Entity', 'PrimaryGeneratedColumn', 'Column', ...(indexes ? ['Index'] : []), ...(references.length > 0 ? ['ManyToOne', 'JoinColumn'] : [])];
    const parents = [...new Set(references.map(field => field.references!.entity))].filter(entity => entity !== spec.name)
        .map(entity => `import { ${entity} } from "./${entity}";\n`).join('');
    return `import { ${imported.join(', ')} } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";
${parents}
/**
 * ${spec.name} (table ${table}). Written by npm run tenshi generate: change it freely, and
 * write a new migration for every change of the table.
 */
@Entity("${table}")
${indexes}export class ${spec.name} {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

${members}${tenantColumn}
  /** The user who created the row */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  user_id: string | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  updated_date: Date | null;
}
`;
}

/** The entity of a bridge table: the two ids are its primary key. */
function bridgeEntityContent(bridge: BridgeSpec): string {
    const side = (side: BridgeSide) => `  @PrimaryColumn({ type: "int", unsigned: true })
  ${side.column}: number;

  @ManyToOne(() => ${side.entity}, { onDelete: "${bridge.onDelete}" })
  @JoinColumn({ name: "${side.column}" })
  ${side.column.replace(/_id$/, '')}?: ${side.entity};
`;
    return `import { Entity, PrimaryColumn, Column, ManyToOne, JoinColumn } from "typeorm";
import { ${bridge.left.entity} } from "./${bridge.left.entity}";
import { ${bridge.right.entity} } from "./${bridge.right.entity}";

/**
 * ${bridge.name} (table ${bridge.table}): one row for every ${bridge.left.entity} and ${bridge.right.entity} that go together
 * (many to many). Written by npm run tenshi generate: write a new migration for every change of the table.
 */
@Entity("${bridge.table}")
export class ${bridge.name} {
${side(bridge.left)}
${side(bridge.right)}
  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;
}
`;
}

/** The lines inside CREATE TABLE of a table. */
function tableColumnsSql(spec: ModuleSpec): string[] {
    const table = tableOf(spec);
    return [
        '`id` int UNSIGNED NOT NULL AUTO_INCREMENT',
        ...spec.fields.map(field => {
            const type = field.references ? 'int UNSIGNED' : SQL_TYPE[field.type];
            return `\`${field.name}\` ${type}${field.type === 'boolean' ? '' : field.nullable ? ' NULL' : ' NOT NULL'}`;
        }),
        ...(spec.tenant ? ['`tenant_id` varchar(36) NULL'] : []),
        '`user_id` varchar(100) NULL',
        "`is_deleted` tinyint NOT NULL DEFAULT '0'",
        '`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP',
        '`updated_date` datetime NULL',
        ...spec.fields.filter(field => field.unique).map(field => `UNIQUE INDEX \`${indexName(table, [field.name], true)}\` (\`${field.name}\`)`),
        ...plainIndexesOf(spec).map(index =>
            `${index.unique ? 'UNIQUE INDEX' : 'INDEX'} \`${index.name ?? indexName(table, index.fields, index.unique)}\` (${index.fields.map(field => `\`${field}\``).join(', ')})`),
        ...spec.fields.filter(field => field.references).map(field =>
            `CONSTRAINT \`${foreignKeyName(table, field.name)}\` FOREIGN KEY (\`${field.name}\`) REFERENCES \`${plural(snakeOf(field.references!.entity))}\` (\`id\`) ON DELETE ${field.references!.onDelete}`),
        'PRIMARY KEY (`id`)',
    ];
}

function bridgeColumnsSql(bridge: BridgeSpec): string[] {
    const side = (side: BridgeSide) => [
        `\`${side.column}\` int UNSIGNED NOT NULL`,
    ];
    const constraint = (side: BridgeSide) =>
        `CONSTRAINT \`${foreignKeyName(bridge.table, side.column)}\` FOREIGN KEY (\`${side.column}\`) REFERENCES \`${plural(snakeOf(side.entity))}\` (\`id\`) ON DELETE ${bridge.onDelete}`;
    return [
        ...side(bridge.left), ...side(bridge.right),
        '`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP',
        `PRIMARY KEY (\`${bridge.left.column}\`, \`${bridge.right.column}\`)`,
        `INDEX \`${indexName(bridge.table, [bridge.right.column], false)}\` (\`${bridge.right.column}\`)`,
        constraint(bridge.left), constraint(bridge.right),
    ];
}

/** A `queryRunner.query(...)` that creates a table from its lines. */
function createTableStatement(table: string, columns: string[]): string {
    const sql = columns.map((column, index) => `            "${column.replace(/"/g, '\\"')}${index < columns.length - 1 ? ', ' : ''}" +`).join('\n');
    return `        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS \`${table}\` (" +
${sql}
            ") ENGINE=InnoDB");`;
}

function migrationContent(feature: FeatureSpec, id: number, name: string, tables: ModuleSpec[], bridges: BridgeSpec[]): string {
    const ordered = orderedTables(tables);
    const creates = [
        ...ordered.map(table => createTableStatement(tableOf(table), tableColumnsSql(table))),
        ...bridges.map(bridge => createTableStatement(bridge.table, bridgeColumnsSql(bridge))),
    ].join('\n');
    const drops = [...bridges.map(bridge => bridge.table), ...[...ordered].reverse().map(tableOf)]
        .map(table => `        await queryRunner.query("DROP TABLE IF EXISTS \`${table}\`");`).join('\n');
    const names = [...ordered.map(tableOf), ...bridges.map(bridge => bridge.table)];
    return `import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "@TenshiJS/persistance/MigrationHelpers";

/**
 * The table${names.length > 1 ? 's' : ''} ${names.join(', ')} of the module ${feature.folder}.
 * CREATE TABLE IF NOT EXISTS: it can run again on a database that already has the tables.
 */
export class ${name}${id} implements MigrationInterface {
    name = "${name}${id}";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
${creates}
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
${drops}
    }
}
`;
}

//*************************************** */
//   Validations, repository, service, controller, module
//*************************************** */

/** The fields a POST needs: the ones that cannot be null (a boolean always has its default). */
function requiredFieldsOf(spec: { fields: FieldSpec[] }): FieldSpec[] {
    return spec.fields.filter(field => !field.nullable && field.type !== 'boolean');
}

function validationsContent(spec: ModuleSpec): string {
    const list = requiredFieldsOf(spec).map(field => `        req.body.${field.name}`).join(',\n');
    return `import { Request } from "@TenshiJS/modules/index";

/**
 * The fields POST /${lowerOf(spec.name)}/add needs (the ones the table cannot leave empty). RequestHandlerBuilder
 * answers 400 when one is missing. Add the regular expressions of your fields here too
 * (setRegexValidation, see tenshi/builtin/user/validations).
 */
export const requiredBodyList = (req: Request): string[] => {
    return [
${list}
    ];
};
`;
}

function repositoryContent(spec: ModuleSpec, imports: Imports): string {
    return `import GenericRepository from "@TenshiJS/generics/Repository/GenericRepository";
import { ${spec.name} } from "${imports.table(spec.name, 'entity')}";

/**
 * The queries of ${spec.name}. GenericRepository already has add, update, remove, the logical delete, the pages and
 * the filter of the organization: add here only what is specific to ${spec.name} (a search by one field...).
 */
export default class ${spec.name}Repository extends GenericRepository {
    constructor() {
        super(${spec.name});
    }
}
`;
}

function serviceContent(spec: ModuleSpec): string {
    const event = lowerOf(spec.name);
    return `import GenericService from "@TenshiJS/generics/Services/GenericService";
import { RuleError } from "@TenshiJS/errors/RuleError";
import { RequestHandler } from "@TenshiJS/modules/index";
import { eventBus } from "@TenshiJS/events/EventBus";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { createdChanges, updatedChanges } from "@TenshiJS/events/EntityChanges";
import type { EventContext } from "@TenshiJS/events/TenshiEvents";

/*
    The service of ${spec.name}: its business rules, and the events it publishes (TypeScript declaration
    merging, see tenshi/events/TenshiEvents.ts). The module lists them in auditedActions, so the audit
    trail always has them.
*/
declare module "tenshi/events/TenshiEvents" {
    interface TenshiEventMap {
        "${event}.created": { id: number | null; changes: Record<string, unknown>; context: EventContext };
        "${event}.updated": { id: number | null; changes: Record<string, unknown>; context: EventContext };
        "${event}.deleted": { id: number | null; logical: boolean; context: EventContext };
    }
}

// tenshi:service-types

/**
 * The rule errors of ${spec.name}: a service throws one with a code and a message that is safe to show to the
 * client; the controller maps the code to an HTTP status (see ${spec.name}Controller.ts).
 */
export class ${spec.name}RuleError extends RuleError<"not_found" | "invalid"> {}

/**
 * The business rules of ${spec.name}. GenericService already validates the role, the fields and the logical delete
 * and writes the answers; the three methods below tell the rest of the application what happened.
 */
export default class ${spec.name}Service extends GenericService {

    async notifyCreated(reqHandler: RequestHandler, entity: any): Promise<void> {
        await eventBus.publish("${event}.created", {
            id: entity?.id ?? null, changes: createdChanges(entity), context: eventContextOf(reqHandler.getResponse()),
        });
    }

    async notifyUpdated(reqHandler: RequestHandler, id: number | string | null, before: any, after: any): Promise<void> {
        await eventBus.publish("${event}.updated", {
            id: after?.id ?? id ?? null,
            changes: before === null || before === undefined ? createdChanges(after) : updatedChanges(before, after),
            context: eventContextOf(reqHandler.getResponse()),
        });
    }

    async notifyDeleted(reqHandler: RequestHandler, entity: any, logical: boolean): Promise<void> {
        await eventBus.publish("${event}.deleted", {
            id: entity?.id ?? null, logical, context: eventContextOf(reqHandler.getResponse()),
        });
    }

    // tenshi:service-methods
}
`;
}

function controllerContent(spec: ModuleSpec, imports: Imports): string {
    return `import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { ${spec.name} } from "${imports.table(spec.name, 'entity')}";
import ${spec.name}Repository from "${imports.table(spec.name, 'repository')}";
import ${spec.name}Service, { ${spec.name}RuleError } from "${imports.table(spec.name, 'service')}";

/** The HTTP status of each code of ${spec.name}RuleError (a code that is not here answers 400). */
const ${rulesConstOf(spec.name)}: RuleTable = {
    errorClass: ${spec.name}RuleError,
    codes: { not_found: ConstStatusJson.NOT_FOUND },
    otherwise: ConstStatusJson.VALIDATIONS,
};

/**
 * The controller of ${spec.name}: the generic CRUD with its own repository and service, and the actions of the
 * extra endpoints (npm run tenshi generate endpoint writes them below).
 */
export default class ${spec.name}Controller extends ActionController {
    constructor() {
        super(${spec.name}, new ${spec.name}Repository(), new ${spec.name}Service());
    }

    // tenshi:actions

    /** The answer of an error thrown by an action: a rule error of the table above, or a general error (500) with a reference in the log. */
    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, ${rulesConstOf(spec.name)});
    }
}
`;
}

/** The list convention of a table: it sorts by every column, searches its text columns and filters by the simple ones. */
function listOf(spec: ModuleSpec): NonNullable<Parameters<typeof generateRoutesContent>[3]>["list"] {
    const filters: Record<string, "eq" | "number" | "bool" | "date"> = {};
    for (const field of spec.fields) {
        // The names of the convention (?sort=, ?q=, ?page=...) cannot be a filter
        if (["sort", "order", "q", "page", "size", "id"].includes(field.name) || /_(from|to)$/.test(field.name) && ["sort", "order", "q", "page", "size", "id"].includes(field.name.replace(/_(from|to)$/, ""))) continue;
        if (field.type === "string") filters[field.name] = "eq";
        else if (field.type === "int" || field.type === "number") filters[field.name] = "number";
        else if (field.type === "boolean") filters[field.name] = "bool";
        else if (field.type === "date") filters[field.name] = "date";
    }
    filters.created_date = "date";
    return {
        sort: [...new Set(["id", ...spec.fields.filter(field => field.type !== "json" && field.type !== "text").map(field => field.name), "created_date"])],
        search: spec.fields.filter(field => field.type === "string" || field.type === "text").map(field => field.name),
        filters,
    };
}

/** The routes of a table: the CRUD of the generic generator, and the anchor where the extra endpoints go. */
function routesContent(spec: ModuleSpec, imports: Imports): string {
    const text = generateRoutesContent(spec.name, [], requiredFieldsOf(spec).map(field => `req.body.${field.name}`), {
        entityImport: imports.table(spec.name, 'entity'),
        dtoImport: imports.table(spec.name, 'dto'),
        roleModule: roleModuleOf(spec),
        controllerImport: imports.table(spec.name, 'controller'),
        validationsImport: imports.table(spec.name, 'validations'),
        list: listOf(spec),
    });
    return text.replace('\n    }\n}\n\nexport default',
        '\n\n        // tenshi:endpoints (npm run tenshi generate endpoint writes the extra routes above this line)\n    }\n}\n\nexport default');
}

/** The grantTo of the CRUD of a table. */
/** A tenant entity of a generated module: its rows belong to an organization and to the account in user_id (see TenantRowOwner). */
const ownedEntityText = (name: string): string => `{ entity: ${name}, ownedBy: { userColumn: "user_id" } }`;

const crudGrantTo = (spec: ModuleSpec): string => spec.tenant ? '["admin", "owner"]' : '["admin"]';
const quoted = (list: string[]) => `[${list.map(item => `"${item}"`).join(', ')}]`;

/** A permission of the list "permissions" of defineModule: what it is, and its texts for people by language (PermissionTexts.ts). */
function permissionEntry(what: string, description: string, grantTo: string, texts: PermissionTextsSpec): string {
    const inside = [`${what}, description: ${JSON.stringify(description)}, grantTo: ${grantTo},`, ...permissionTextLines(texts)];
    return `{\n${inside.map(line => `            ${line}`).join('\n')}\n        }`;
}

/** The permissions the module declares for a table: each action of its CRUD (with its own name for people) and of every extra endpoint. */
function tablePermissionLines(spec: ModuleSpec): string[] {
    const noun = words(tableOf(spec));
    return [
        ...CRUD_ACTIONS.map(action => permissionEntry(`module: "${roleModuleOf(spec)}", actions: ["${action}"]`, `Manage ${spec.name}`, crudGrantTo(spec),
            crudTexts(action, noun, spec.labels))),
        ...(spec.endpoints ?? []).map(endpointPermissionLine.bind(null, spec)),
    ];
}

function endpointPermissionLine(spec: ModuleSpec, endpoint: EndpointSpec): string {
    const texts = declaredTexts(`${endpoint.name} ${words(tableOf(spec))}`, endpoint.description, endpoint.texts);
    return permissionEntry(`module: "${roleModuleOf(spec)}", actions: ["${endpoint.action}"]`,
        `${spec.name} ${endpoint.name}${endpoint.description ? `: ${endpoint.description}` : ''}`, quoted(endpoint.grantTo), texts);
}

function permissionSpecLine(permission: PermissionSpec): string {
    const what = permission.key !== undefined ? `key: "${permission.key}"` : `module: "${permission.module}", actions: ${quoted(permission.actions ?? [])}`;
    const name = permission.key ?? `${(permission.actions ?? []).join(' ')} ${permission.module}`;
    return permissionEntry(what, permission.description, quoted(permission.grantTo), declaredTexts(name, permission.description, permission.texts));
}

/** The three events of the CRUD of a table, and the one of every audited endpoint. */
function tableAuditedActions(spec: ModuleSpec): string[] {
    const lower = lowerOf(spec.name);
    return [
        `${lower}.created`, `${lower}.updated`, `${lower}.deleted`,
        ...(spec.endpoints ?? []).filter(endpoint => endpoint.audited).map(endpoint => endpointEventOf(spec, endpoint)),
    ];
}

function moduleContent(feature: FeatureSpec, imports: Imports): string {
    const tenantTables = feature.tables.filter(table => table.tenant);
    const permissions = [...feature.tables.flatMap(tablePermissionLines), ...feature.permissions.map(permissionSpecLine)];
    const audited = [...feature.tables.flatMap(tableAuditedActions), ...feature.auditedActions];
    const entities = [...feature.tables.map(table => table.name), ...feature.bridges.map(bridge => bridge.name)];
    const importLines = [
        ...feature.tables.flatMap(table => [
            `import { ${table.name} } from "${imports.table(table.name, 'entity')}";`,
            `import ${table.name}Routes from "${imports.table(table.name, 'routes')}";`,
        ]),
        ...feature.bridges.map(bridge => `import { ${bridge.name} } from "${imports.table(bridge.name, 'entity')}";`),
    ];
    const who = tenantTables.length > 0 ? 'the administrator (and the owner of every organization for the tables of an organization)' : 'the administrator';
    return `import { defineModule } from "@TenshiJS/modules/defineModule";
import { appModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
${importLines.join('\n')}

/**
 * Module ${feature.folder}: ${feature.description}. Made by npm run tenshi generate.
 * MODULES.${feature.folder} of tenshi-config.json turns it on or off (on by default).
 */
export const ${camelOf(feature.name)}Module = defineModule({
    name: "${feature.folder}",
    version: "1.0.0",
    description: ${JSON.stringify(feature.description)},
    enabledByDefault: true,
    routes: () => [${feature.tables.map(table => `new ${table.name}Routes()`).join(', ')}],
    entities: [${entities.join(', ')}],
    migrations: [appModuleMigrationsDir("${feature.folder}")],${tenantTables.length > 0 ? `
    // Multi-tenant: the rows belong to an organization (the column tenant_id); ownedBy says whose a row is
    // (its user_id), which npm run tenancy:to-multi -- --strategy=per-user needs to put it in the organization of its account
    tenantEntities: [${tenantTables.map(table => ownedEntityText(table.name)).join(', ')}],` : ''}
    // The roles that get these permissions the first time they are seeded: ${who}. Give a role
    // more with PUT /roles/:code/permissions, or add "client" to grantTo to give it to every client.
    // texts: the name and description people read in the screen of the roles, in each language of the application
    permissions: [
${permissions.map(line => `        ${line},`).join('\n')}
    ],
    // Always written to the audit trail, even with AUDIT.ENABLED off (the services publish them)
    auditedActions: ${quoted(audited)},
});
`;
}

//*************************************** */
//   The tests
//*************************************** */

/** A value for a field in the tests: a unique text carries [seed] (the run id). [foreign] is the value of a foreign key. */
function sampleValue(field: FieldSpec, seed: string, variant: number, foreign: (entity: string) => string): string {
    if (field.references) return foreign(field.references.entity);
    switch (field.type) {
        case 'string':
        case 'text': return field.unique ? `\`\${${seed}}-${field.name}-\${${variant}}\`` : `"test ${field.name}"`;
        case 'int': return String(10 + variant);
        case 'number': return `${10 + variant}.5`;
        case 'boolean': return 'true';
        case 'date': return '"2026-01-31T12:00:00.000Z"';
        case 'json': return '{ "key": "value" }';
    }
}

const unitForeign = () => '1';
const parentForeign = (entity: string) => `parents.${entity}`;

function unitTestContent(feature: FeatureSpec, spec: ModuleSpec, imports: Imports): string {
    const required = requiredFieldsOf(spec).map(field => field.name);
    const sample = spec.fields.map(field => `${field.name}: ${sampleValue(field, '"unit"', 1, unitForeign)}`).join(', ');
    const lower = lowerOf(spec.name);
    const module = `${camelOf(feature.name)}Module`;
    return `import ${spec.name}DTO from "${imports.table(spec.name, 'dto')}";
import { requiredBodyList } from "${imports.table(spec.name, 'validations')}";
import ${spec.name}Service from "${imports.table(spec.name, 'service')}";
import ${spec.name}Routes from "${imports.table(spec.name, 'routes')}";
import { ${module} } from "${imports.module()}";
import { eventBus } from "@TenshiJS/events/EventBus";
import { ${spec.name} } from "${imports.table(spec.name, 'entity')}";

/*
    Generated by npm run tenshi generate (${spec.name}): the DTO, the validations, the events of the service
    and the declaration of the module, without a database.
*/

const request = (body: any) => ({ body } as any);
const handler = { getResponse: () => ({ locals: {} }) } as any;

describe("${spec.name} (generated): unit", () => {
    it("the DTO turns the body into the entity and the entity into the answer", () => {
        const body = { ${sample} };
        const dto = new ${spec.name}DTO(request(body));
        const entity = dto.entityFromPostBody() as ${spec.name};
        expect(entity).toBeInstanceOf(${spec.name});
${spec.fields.map(field => `        expect(entity.${field.name}).toEqual(body.${field.name});`).join('\n')}
        expect(entity.created_date).toBeInstanceOf(Date);
        expect(dto.entityFromPutBody().updated_date).toBeInstanceOf(Date);

        entity.id = 7;
        const answer = dto.entityToResponse(entity);
        expect(answer.id).toBe(7);
${spec.fields.map(field => `        expect(answer.${field.name}).toEqual(body.${field.name});`).join('\n')}
        expect(dto.entitiesToResponse(null)).toEqual([]);
        expect(dto.entitiesToResponse([entity])).toHaveLength(1);
    });

    it("the POST requires the fields the table cannot leave empty", () => {
        const body = { ${sample} };
        expect(requiredBodyList(request(body))).toHaveLength(${required.length});
        expect(requiredBodyList(request({}))).toEqual(${JSON.stringify(required.map(() => null)).replace(/null/g, 'undefined')});
    });

    it("the service publishes the events of the module (they are audited)", async () => {
        const seen: string[] = [];
        for (const name of ["${lower}.created", "${lower}.updated", "${lower}.deleted"] as const) {
            eventBus.on(name, (event: any) => { seen.push(\`\${name}:\${event.id}\`); }, { name: \`generated-test:\${name}\` });
        }
        const service = new ${spec.name}Service();
        await service.notifyCreated(handler, { id: 5 });
        await service.notifyUpdated(handler, 5, { id: 5 }, { id: 5 });
        await service.notifyUpdated(handler, 6, null, { id: 6 });
        await service.notifyDeleted(handler, { id: 5 }, true);
        await service.notifyDeleted(handler, null, false);
        expect(seen).toEqual(["${lower}.created:5", "${lower}.updated:5", "${lower}.updated:6", "${lower}.deleted:5", "${lower}.deleted:null"]);
    });

    it("the module declares its entity, routes, migrations, permissions and audited actions", () => {
        expect(${module}.name).toBe("${feature.folder}");
        expect(${module}.entities).toContain(${spec.name});
        // The routes are made when the app starts (a controller opens the database): here only that they are declared
        expect(typeof ${module}.routes).toBe("function");
        expect(typeof ${spec.name}Routes).toBe("function");
        expect(${module}.migrations).toHaveLength(1);
        expect(${module}.permissions).toContainEqual(expect.objectContaining({ module: "${roleModuleOf(spec)}", grantTo: ${crudGrantTo(spec)} }));
        expect(${module}.auditedActions).toEqual(expect.arrayContaining(["${lower}.created", "${lower}.updated", "${lower}.deleted"]));
        expect(${module}.tenantEntities ?? []).${spec.tenant ? `toContainEqual(expect.objectContaining({ entity: ${spec.name}, ownedBy: { userColumn: "user_id" } }))` : `not.toContainEqual(expect.objectContaining({ entity: ${spec.name} }))`};
    });

    // tenshi:pending-tests
});
`;
}

/** The code of the tests that creates the rows [chain] needs before a row of the table (and removes them at the end). */
function parentRowsCode(chain: ModuleSpec[], create: (table: ModuleSpec) => string, indent: string): string {
    return chain.map(table => `${indent}${create(table)}`).join('\n');
}

function integrationTestContent(feature: FeatureSpec, spec: ModuleSpec, imports: Imports): string {
    const chain = ancestorsOf(feature, spec.name);
    const body = (field: FieldSpec[], variant: number, seed = 'run') =>
        field.map(item => `${item.name}: ${sampleValue(item, seed, variant, parentForeign)}`).join(', ');
    const editable = spec.fields.find(field => (field.type === 'string' || field.type === 'text') && !field.unique);
    const entities = [...chain, spec];
    const parentImports = chain.map(table => `import { ${table.name} } from "${imports.table(table.name, 'entity')}";\nimport ${table.name}Repository from "${imports.table(table.name, 'repository')}";\n`).join('');
    const parents = chain.length > 0 ? `
    // The rows ${spec.name} refers to (they are removed after the rows of ${spec.name})
    const parents: Record<string, number> = {};
    const parentRows: Array<{ entity: any; id: number }> = [];` : '';
    const makeParents = parentRowsCode(chain, table => `{
            const repo = new ${table.name}Repository();
            await repo.ready();
            const row = await repo.add({ ${body(table.fields, 0)} });
            parents.${table.name} = row.id;
            parentRows.push({ entity: ${table.name}, id: row.id });
        }`, '        ');
    const removeParents = chain.length > 0 ? `
        for (const row of [...parentRows].reverse()) {
            await ds.getRepository(row.entity).delete({ id: row.id } as any);
        }` : '';
    return `import { In } from "typeorm";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
${parentImports}import { ${spec.name} } from "${imports.table(spec.name, 'entity')}";
import ${spec.name}Repository from "${imports.table(spec.name, 'repository')}";
import { describeWithDb, newRunId } from "${imports.support()}";

/*
    Generated by npm run tenshi generate (${spec.name}): its repository against MariaDB (the tables come
    from the migration). It removes only the rows it created.
*/

const run = newRunId();

describeWithDb("${spec.name} (generated): repository against MariaDB", () => {
    let repository: ${spec.name}Repository;
    const createdIds: number[] = [];${parents}

    beforeAll(async () => {
        await Database.getInstance([${entities.map(table => table.name).join(', ')}]);
${makeParents}${chain.length > 0 ? '\n' : ''}        repository = new ${spec.name}Repository();
        await repository.ready();
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        if (createdIds.length > 0) {
            await ds.getRepository(${spec.name}).delete({ id: In(createdIds) } as any);
        }${removeParents}
        await Database.closeConnection();
    });

    it("adds a row and finds it by id", async () => {
        const row = await repository.add({ ${body(spec.fields, 1)} });
        createdIds.push(row.id);
        expect(row.id).toBeGreaterThan(0);
        expect(row.is_deleted).toBeFalsy();
        expect((await repository.findById(row.id, true))?.id).toBe(row.id);
    });

    it("updates a row${editable ? '' : ' (it has no text field to change: it sends the same values)'}", async () => {
        const row = await repository.add({ ${body(spec.fields, 2)} });
        createdIds.push(row.id);
        const changed = await repository.update(row.id, { ${editable ? `${editable.name}: "edited"` : body(spec.fields, 2)} }, true);
        ${editable ? `expect(changed?.${editable.name}).toBe("edited");` : 'expect(changed?.id).toBe(row.id);'}
        expect(await repository.update(987654321, {}, true)).toBeNull();
    });

    it("deletes a row logically: it is no longer found, but it is still there", async () => {
        const row = await repository.add({ ${body(spec.fields, 3)} });
        createdIds.push(row.id);
        expect(await repository.logicalRemove(row.id)).not.toBeNull();
        expect(await repository.findById(row.id, true)).toBeNull();
        expect((await repository.findById(row.id, false))?.is_deleted).toBeTruthy();
    });
});
`;
}

/**
 * The e2e test. [mount] "app": the module is in APP_MODULES, so createApp() has it (what a real module does);
 * "inline": the entity and the routes are given to createApp (the test of the generator, where the module is not registered).
 */
function e2eTestContent(feature: FeatureSpec, spec: ModuleSpec, imports: Imports, mount: 'app' | 'inline'): string {
    const lower = lowerOf(spec.name);
    const chain = ancestorsOf(feature, spec.name);
    const body = (fields: FieldSpec[], variant: number) => fields.map(field => `${field.name}: ${sampleValue(field, 'RUN', variant, parentForeign)}`).join(', ');
    const editable = spec.fields.find(field => (field.type === 'string' || field.type === 'text') && !field.unique);
    const edited = editable ? `{ ${editable.name}: "edited" }` : '{}';
    const all = [...chain, spec];
    const create = mount === 'app'
        ? 'createApp()'
        : `createApp({ entities: [${all.map(table => table.name).join(', ')}], routes: [${all.map(table => `new ${table.name}Routes()`).join(', ')}] })`;
    const entityImports = [
        ...chain.map(table => `import { ${table.name} } from "${imports.table(table.name, 'entity')}";`),
        `import { ${spec.name} } from "${imports.table(spec.name, 'entity')}";`,
        ...(mount === 'inline' ? all.map(table => `import ${table.name}Routes from "${imports.table(table.name, 'routes')}";`) : []),
    ].join('\n');
    const parents = chain.length > 0 ? `
    // The rows ${spec.name} refers to (created through the API, removed after the rows of ${spec.name})
    const parents: Record<string, number> = {};
    const parentRows: Array<{ entity: any; id: number }> = [];` : '';
    const makeParents = chain.map(table => `
        const ${camelOf(table.name)} = await api().post("/${lowerOf(table.name)}/add").set(as()).send({ ${body(table.fields, 0)} });
        parents.${table.name} = ${camelOf(table.name)}.body.data.id;
        parentRows.push({ entity: ${table.name}, id: parents.${table.name} });`).join('');
    const removeParents = chain.length > 0 ? `
        for (const row of [...parentRows].reverse()) {
            await ds.getRepository(row.entity).delete({ id: row.id } as any);
        }` : '';
    return `import request from "supertest";
import { Express } from "express";
import { In, MoreThanOrEqual } from "typeorm";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { AuditLog } from "@TenshiJS/entity/AuditLog";
import { Log } from "@TenshiJS/entity/Log";
import { createApp } from "@TenshiJS/app/App";
${entityImports}
import { describeWithDb, newRunId } from "${imports.support()}";

/*
    Generated by npm run tenshi generate (${spec.name}): the routes of ${spec.name} end to end (the whole app in the
    process, against the e2e database): the CRUD and the bulk routes as the super administrator, the
    audit trail, and the answers to a request without a token. It removes only the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
const RUN = newRunId();
const startedAt = new Date(Date.now() - 5000);

describeWithDb("${spec.name} endpoints (generated)", () => {
    let app: Express;
    let token = "";
    const createdIds: number[] = [];${parents}
    const api = () => request(app);
    const as = () => ({ authorization: \`Bearer \${token}\`, "x-api-key": config.SERVER.SECRET_API_KEY });

    beforeAll(async () => {
        app = await ${create};
        const login = await api().post("/auth/login").set("x-api-key", config.SERVER.SECRET_API_KEY)
            .send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD });
        token = login.body.data.access_token;${makeParents}
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        if (createdIds.length > 0) {
            await ds.getRepository(${spec.name}).delete({ id: In(createdIds) } as any);
        }${removeParents}
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query("DELETE FROM user_sessions WHERE created_date >= ?", [startedAt]);
        await Database.closeConnection();
    });

    it("creates one, and the audit trail has it", async () => {
        const response = await api().post("/${lower}/add").set(as()).send({ ${body(spec.fields, 1)} });
        expect(response.status).toBe(200);
        expect(response.body.data).toHaveProperty("id");
        createdIds.push(response.body.data.id);
        const audit = await (await Database.getInstance()).getRepository(AuditLog)
            .findOne({ where: { action: "${lower}.created", entity_id: String(response.body.data.id) } });
        expect(audit).not.toBeNull();
    });

    it("answers 400 when a required field is missing", async () => {
        const response = await api().post("/${lower}/add").set(as()).send({});
        expect(response.status).toBe(${requiredFieldsOf(spec).length > 0 ? 400 : 200});
        if (response.status === 200) createdIds.push(response.body.data.id);
    });

    it("reads it, lists it and edits it", async () => {
        const id = createdIds[0];
        const one = await api().get("/${lower}/get").query({ id }).set(as());
        expect(one.status).toBe(200);
        expect(one.body.data.id).toBe(id);

        const all = await api().get("/${lower}/get_all").query({ page: 1, size: 10 }).set(as());
        expect(all.status).toBe(200);
        expect(Array.isArray(all.body.data)).toBe(true);

        const edited = await api().put("/${lower}/edit").query({ id }).set(as()).send(${edited});
        expect(edited.status).toBe(200);
        expect(edited.body.data.id).toBe(id);
    });

    it("creates, edits and deletes several at once", async () => {
        const added = await api().post("/${lower}/add_multiple").set(as()).send([{ ${body(spec.fields, 2)} }, { ${body(spec.fields, 3)} }]);
        expect(added.status).toBe(200);
        const ids: number[] = (added.body.data.success ?? added.body.data ?? []).map((row: any) => row.id ?? row.data?.id).filter(Boolean);
        createdIds.push(...ids);
        expect(ids).toHaveLength(2);

        const byIds = await api().patch("/${lower}/edit_multiple_by_ids").set(as()).send({ ids, ...${edited} });
        expect(byIds.status).toBe(200);

        const removed = await api().post("/${lower}/delete_multiple").set(as()).send({ ids });
        expect(removed.status).toBe(200);
    });

    it("deletes one, and then it is not found", async () => {
        const id = createdIds[0];
        expect((await api().delete("/${lower}/delete").query({ id }).set(as())).status).toBe(200);
        expect((await api().get("/${lower}/get").query({ id }).set(as())).status).toBe(404);
    });

    it("refuses a request with an invalid token or without one", async () => {
        const invalid = await api().get("/${lower}/get_all").set({ authorization: "Bearer not-a-token", "x-api-key": config.SERVER.SECRET_API_KEY });
        expect(invalid.status).toBe(401);
        // Without a session it is 401 too: sign in first
        expect((await api().get("/${lower}/get_all").set("x-api-key", config.SERVER.SECRET_API_KEY)).status).toBe(401);
    });

    // tenshi:e2e-tests
});
`;
}

//*************************************** */
//   Extra endpoints: the skeleton of the route, the controller and the service
//*************************************** */

const CLASS_PREFIX = (spec: ModuleSpec, endpoint: EndpointSpec) => `${pascalOf(endpoint.name)}${spec.name}`;

/** The functions of the generic controllers: an endpoint cannot be named like one (Spec.ts checks it). */
export const RESERVED_ENDPOINT_NAMES = [
    'insert', 'insertMultiple', 'update', 'updateMultiple', 'updateMultipleByIds', 'delete', 'deleteMultiple', 'getById', 'getAll',
    'run', 'runAction', 'answerError', 'answerRules', 'textLanguage', 'httpExec', 'validateRole','updateAndNotify', 'getService', 'getRepository', 'setRepository',
    'getEntityName', 'getControllerName', 'codeResponse', 'getByCode', 'constructor',
];

function interfaceOf(name: string, doc: string, fields: FieldSpec[], optionalAll: boolean): string {
    if (fields.length === 0) return `/** ${doc} */\nexport type ${name} = Record<string, never>;\n`;
    const members = fields.map(field => `    ${field.name}${optionalAll || field.nullable ? '?' : ''}: ${TS_TYPE[field.type]};`).join('\n');
    return `/** ${doc} */\nexport interface ${name} {\n${members}\n}\n`;
}

function schemaOf(fields: FieldSpec[]): string {
    const required = fields.filter(field => !field.nullable);
    return `{ type: "object"${required.length > 0 ? `, required: ${quoted(required.map(field => field.name))}` : ''}, properties: { ${fields.map(field => `${field.name}: ${JSON_SCHEMA_TYPE[field.type]}`).join(', ')} } }`;
}

const readsQuery = (endpoint: EndpointSpec) => endpoint.method === 'GET' || endpoint.method === 'DELETE';
const successMessage = (endpoint: EndpointSpec) => endpoint.method === 'GET' ? 'GET_ALL_SUCCESS' : endpoint.method === 'DELETE' ? 'DELETE_SUCCESS' : 'UPDATE_SUCCESS';

/** The text of an endpoint in every file it touches. */
export interface EndpointSnippets {
    route: string;
    action: string;
    serviceMethods: string;
    serviceTypes: string;
    event: string | null;
    pendingTest: string;
    e2eTest: string;
}

export function endpointSnippets(spec: ModuleSpec, endpoint: EndpointSpec): EndpointSnippets {
    const lower = lowerOf(spec.name);
    const route = `${lower}/${endpoint.path}`.replace(/^/, '/');
    const method = endpoint.method.toLowerCase();
    const prefix = CLASS_PREFIX(spec, endpoint);
    const source = readsQuery(endpoint) ? 'query' : 'body';
    const required = endpoint.body.filter(field => !field.nullable).map(field => `req.${source}.${field.name}`);
    const event = endpointEventOf(spec, endpoint);
    const what = endpoint.description !== '' ? `: ${endpoint.description}` : '';
    const summary = endpoint.description !== '' ? endpoint.description : `${spec.name} ${endpoint.name}`;
    const describe = `        this.describe("${method}", \`\${this.getRouterName()}/${endpoint.path}\`, {
            summary: ${JSON.stringify(summary)},${endpoint.body.length > 0 ? `\n            ${readsQuery(endpoint) ? 'query' : 'body'}: ${readsQuery(endpoint)
                ? `{ ${endpoint.body.map(field => `${field.name}: ${JSON_SCHEMA_TYPE[field.type]}`).join(', ')} }` : schemaOf(endpoint.body)},` : ''}${endpoint.response.length > 0 ? `\n            response: ${schemaOf(endpoint.response)},` : ''}
        });`;
    return {
        route: `        // ${endpoint.method} ${route}${what}
${describe}
        this.router.${method}(\`\${this.getRouterName()}/${endpoint.path}\`, async (req: Request, res: Response) => {
            const requestHandler: RequestHandler =
                new RequestHandlerBuilder(res, req)
                    .setMethod("${endpoint.name}${spec.name}")${required.length > 0 ? `\n                    .setRequiredFiles([${required.join(', ')}], ${JSON.stringify(endpoint.body.filter(field => !field.nullable).map(field => field.name))})` : ''}
                    .requirePermission("${permissionOf(spec, endpoint.action)}")${endpoint.method === 'GET' ? '' : '\n                    .transactional()'}
                    .build();

            (this.getController() as ${spec.name}Controller).${endpoint.name}(requestHandler);
        });

`,
        action: `    /**
     * ${endpoint.method} ${route}${what}
     * The business rule is ${spec.name}Service.${endpoint.name}: it is a TODO until you write it.
     */
    async ${endpoint.name}(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => {
            const service = this.getService() as ${spec.name}Service;
            // 400 when a field the route requires (setRequiredFiles) is missing
            if (!service.validateRequiredFields(reqHandler, reqHandler.getResponse().locals.validation)) return;
            const result = await service.${endpoint.name}(reqHandler, reqHandler.getRequest().${source}, viewer);
            return httpExec.successAction(result, ConstHTTPRequest.${successMessage(endpoint)});
        });
    }

`,
        serviceMethods: `    /**
     * ${endpoint.method} ${route}${what}
     *
     * TODO: write the business rule of ${spec.name}.${endpoint.name} here (read and write with the repositories of the
     * module${endpoint.audited ? `, and call this.notify${pascalOf(endpoint.name)}(...) when it changes something: "${event}" is audited` : ''}).
     * Until it is written the route answers a general error (500) and the log says where it is. Write its tests too
     * (test/unit/${spec.name}.test.ts has the pending one).
     */
    async ${endpoint.name}(reqHandler: RequestHandler, input: ${prefix}Input, viewer: RequestViewer): Promise<${prefix}Result> {
        throw new Error("${spec.name}.${endpoint.name} is not written yet (${spec.name}Service.${endpoint.name})");
    }
${endpoint.audited ? `
    /** Tells the application, and the audit trail, that ${spec.name}.${endpoint.name} changed something. */
    async notify${pascalOf(endpoint.name)}(reqHandler: RequestHandler, id: number | null, changes: Record<string, unknown> = {}): Promise<void> {
        await eventBus.publish("${event}", { id, changes, context: eventContextOf(reqHandler.getResponse()) });
    }
` : ''}
`,
        serviceTypes: `${interfaceOf(`${prefix}Input`, `What ${endpoint.method} ${route} reads from the ${source}.`, endpoint.body, false)}
${interfaceOf(`${prefix}Result`, `What ${endpoint.method} ${route} answers in "data".`, endpoint.response, false)}
`,
        event: endpoint.audited ? `        "${event}": { id: number | null; changes: Record<string, unknown>; context: EventContext };\n` : null,
        pendingTest: `    it.todo("${endpoint.method} ${route}: write the tests of its business rule (${spec.name}Service.${endpoint.name})");

`,
        e2eTest: `    it("${endpoint.method} ${route} is behind the token (its business rule is still a TODO)", async () => {
        const invalid = await api().${method}("${route}").set({ authorization: "Bearer not-a-token", "x-api-key": config.SERVER.SECRET_API_KEY });
        expect(invalid.status).toBe(401);
    });

`,
    };
}

/** A line is added after the last import of [text] (nothing when it is there). */
export function addImport(text: string, line: string): string {
    if (text.includes(line)) return text;
    const imports = [...text.matchAll(/^import .*;$/gm)];
    const last = imports[imports.length - 1];
    if (!last || last.index === undefined) return `${line}\n${text}`;
    const end = last.index + last[0].length;
    return `${text.slice(0, end)}\n${line}${text.slice(end)}`;
}

/** [snippet] goes in the line before the one that has [anchor]. Throws when the file has no such line. */
export function insertAtAnchor(text: string, anchor: string, snippet: string, file: string): string {
    const index = text.indexOf(anchor);
    if (index < 0) {
        throw new Error(`${file} has no "${anchor}" line (it was not made by the generator, or it was edited): add this by hand:\n${snippet}`);
    }
    const lineStart = text.lastIndexOf('\n', index) + 1;
    return `${text.slice(0, lineStart)}${snippet}${text.slice(lineStart)}`;
}

/** The text of the files of a table with the endpoint added. */
export interface TableTexts {
    routes: string;
    controller: string;
    service: string;
    unitTest: string;
    e2eTest: string;
}

export function addEndpointToTexts(texts: TableTexts, spec: ModuleSpec, endpoint: EndpointSpec, files: Pick<Record<keyof TableTexts, string>, keyof TableTexts>): TableTexts {
    const snippets = endpointSnippets(spec, endpoint);
    let service = insertAtAnchor(texts.service, '// tenshi:service-methods', snippets.serviceMethods, files.service);
    service = insertAtAnchor(service, '// tenshi:service-types', snippets.serviceTypes, files.service);
    service = addImport(service, 'import type { RequestViewer } from "@TenshiJS/generics/Controller/ActionController";');
    if (snippets.event !== null) {
        const declaration = 'interface TenshiEventMap {\n';
        if (!service.includes(declaration)) {
            throw new Error(`${files.service} has no "interface TenshiEventMap" block: declare the event "${endpointEventOf(spec, endpoint)}" by hand`);
        }
        service = service.replace(declaration, `${declaration}${snippets.event}`);
    }
    return {
        routes: insertAtAnchor(texts.routes, '// tenshi:endpoints', snippets.route, files.routes),
        controller: addImport(insertAtAnchor(texts.controller, '// tenshi:actions', snippets.action, files.controller),
            'import { ConstHTTPRequest } from "@TenshiJS/consts/Const";'),
        service,
        unitTest: insertAtAnchor(texts.unitTest, '// tenshi:pending-tests', snippets.pendingTest, files.unitTest),
        e2eTest: insertAtAnchor(texts.e2eTest, '// tenshi:e2e-tests', snippets.e2eTest, files.e2eTest),
    };
}

//*************************************** */
//   Editing the module file (an entity or an endpoint is added to a module that exists)
//*************************************** */

/** The index of the "]" that closes the "[" at [open] (strings are skipped). */
function closingBracket(text: string, open: number): number {
    let depth = 0;
    let quote: string | null = null;
    for (let index = open; index < text.length; index++) {
        const char = text[index];
        if (quote !== null) {
            if (char === '\\') index++;
            else if (char === quote) quote = null;
        } else if (char === '"' || char === "'" || char === '`') {
            quote = char;
        } else if (char === '[') {
            depth++;
        } else if (char === ']') {
            depth--;
            if (depth === 0) return index;
        }
    }
    return -1;
}

/**
 * Adds [item] at the end of the list that starts after [key] ("entities: [", "routes: () => ["). A list on one line
 * stays on one line; a list of lines gets a new line. Returns null when the module has no such list.
 */
export function appendToList(text: string, key: string, item: string): string | null {
    const start = text.indexOf(key);
    if (start < 0) return null;
    const open = start + key.length - 1;
    const close = closingBracket(text, open);
    if (close < 0) return null;
    const inner = text.slice(open + 1, close);
    if (inner.includes('\n')) {
        const lines = inner.replace(/\s+$/, '');
        const lineIndent = /\n( *)\S[^\n]*$/.exec(lines)?.[1] ?? '        ';
        const closeIndent = /\n( *)$/.exec(inner)?.[1] ?? '    ';
        const withComma = lines.endsWith(',') ? lines : `${lines},`;
        return `${text.slice(0, open + 1)}${withComma}\n${lineIndent}${item},\n${closeIndent}${text.slice(close)}`;
    }
    return `${text.slice(0, open + 1)}${inner.trim() === '' ? '' : `${inner.trimEnd()}, `}${item}${text.slice(close)}`;
}

/** The module file with [spec]'s entity, routes, permissions and events added (generate entity). */
export function addTableToModuleText(text: string, spec: ModuleSpec, imports: Imports, file: string): string {
    let result = text;
    const edit = (key: string, item: string) => {
        const next = appendToList(result, key, item);
        if (next === null) throw new Error(`${file} has no "${key}" list: add ${item} by hand`);
        result = next;
    };
    edit('routes: () => [', `new ${spec.name}Routes()`);
    edit('entities: [', spec.name);
    tablePermissionLines(spec).forEach(line => edit('permissions: [', line));
    edit('auditedActions: [', tableAuditedActions(spec).map(action => `"${action}"`).join(', '));
    if (spec.tenant) {
        if (result.includes('tenantEntities: [')) {
            edit('tenantEntities: [', ownedEntityText(spec.name));
        } else {
            result = result.replace(/(\n    entities: \[[^\n]*\],)/, `$1\n    tenantEntities: [${ownedEntityText(spec.name)}],`);
        }
    }
    result = addImport(result, `import ${spec.name}Routes from "${imports.table(spec.name, 'routes')}";`);
    return addImport(result, `import { ${spec.name} } from "${imports.table(spec.name, 'entity')}";`);
}

/** The module file with a bridge entity added to its entities. */
export function addBridgeToModuleText(text: string, bridge: BridgeSpec, imports: Imports, file: string): string {
    const next = appendToList(text, 'entities: [', bridge.name);
    if (next === null) throw new Error(`${file} has no "entities: [" list: add ${bridge.name} by hand`);
    return addImport(next, `import { ${bridge.name} } from "${imports.table(bridge.name, 'entity')}";`);
}

/** The module file with the permission and the audited event of an endpoint added. */
export function addEndpointToModuleText(text: string, spec: ModuleSpec, endpoint: EndpointSpec, file: string): string {
    let result = text;
    const permissions = appendToList(result, 'permissions: [', endpointPermissionLine(spec, endpoint));
    if (permissions === null) throw new Error(`${file} has no "permissions: [" list: add the permission ${permissionOf(spec, endpoint.action)} by hand`);
    result = permissions;
    if (endpoint.audited) {
        const audited = appendToList(result, 'auditedActions: [', `"${endpointEventOf(spec, endpoint)}"`);
        if (audited === null) throw new Error(`${file} has no "auditedActions: [" list: add "${endpointEventOf(spec, endpoint)}" by hand`);
        result = audited;
    }
    return result;
}

/** The imports a file of the module needs, as the layout of the plan resolves them (for the editors of the module file). */
export function moduleImports(feature: FeatureSpec, layout: Layout = { imports: 'alias' }): Imports {
    return importsOf(feature, layout, modulePathOf(feature));
}

//*************************************** */
//   The plan
//*************************************** */

/** The rank of every kind of file: the order of the plan (the files of one table stay together by their rank). */
const RANK: Record<FileId, number> = {
    entity: 0, bridge: 1, migration: 2, dto: 3, validations: 4, repository: 5, service: 6, controller: 7, routes: 8, module: 9,
    unitTest: 10, integrationTest: 11, e2eTest: 12,
};

/** What a plan writes: all of the module, or only some tables and bridges (generate entity). */
export interface PlanOnly {
    tables: string[];
    bridges: string[];
    /** The name of the migration file (default: the name of the module) */
    migrationName?: string;
    /** Write the module file too (default false: it is edited, not written) */
    module?: boolean;
}

/**
 * Every file of the module with its text. [layout.imports] "relative" writes the imports between the files as
 * relative paths (a temporary folder); "alias" writes the aliases of src/ (a real module).
 */
export function planFeature(feature: FeatureSpec, layout: Layout = { imports: 'alias' }, e2eMount: 'app' | 'inline' = 'app', only?: PlanOnly): GeneratedFile[] {
    const migrationId = layout.migrationId ?? Date.now();
    const tables = only ? feature.tables.filter(table => only.tables.includes(table.name)) : feature.tables;
    const bridges = only ? feature.bridges.filter(bridge => only.bridges.includes(bridge.name)) : feature.bridges;
    const files: GeneratedFile[] = [];

    for (const table of tables) {
        const paths = tablePaths(feature, table);
        const imp = (id: TableFileId) => importsOf(feature, layout, paths[id]);
        const base: TableTexts = {
            routes: routesContent(table, imp('routes')),
            controller: controllerContent(table, imp('controller')),
            service: serviceContent(table),
            unitTest: unitTestContent(feature, table, imp('unitTest')),
            e2eTest: e2eTestContent(feature, table, imp('e2eTest'), e2eMount),
        };
        // The extra endpoints are written the same way generate endpoint writes them into a module that exists
        const texts = (table.endpoints ?? []).reduce((current, endpoint) => addEndpointToTexts(current, table, endpoint, paths), base);
        const fields: EntityField[] = table.fields.map(field => ({ name: field.name, type: TS_TYPE[field.type] }));
        const answerFields: EntityField[] = [
            { name: 'id', type: 'number' }, ...fields, { name: 'user_id', type: 'string' },
            { name: 'created_date', type: 'Date' }, { name: 'updated_date', type: 'Date' },
        ];
        const entries: Array<[TableFileId, string]> = [
            ['entity', entityContent(table)],
            ['dto', generateDtoContent(table.name, fields, answerFields, { entityImport: imp('dto').table(table.name, 'entity') })],
            ['validations', validationsContent(table)],
            ['repository', repositoryContent(table, imp('repository'))],
            ['service', texts.service],
            ['controller', texts.controller],
            ['routes', texts.routes],
            ['unitTest', texts.unitTest],
            ['integrationTest', integrationTestContent(feature, table, imp('integrationTest'))],
            ['e2eTest', texts.e2eTest],
        ];
        entries.forEach(([id, content]) => files.push({ id, file: paths[id], content, table: table.name }));
    }
    for (const bridge of bridges) {
        files.push({ id: 'bridge', file: `src/entity/${bridge.name}.ts`, content: bridgeEntityContent(bridge), table: bridge.name });
    }
    const migrationName = only?.migrationName ?? feature.name;
    files.push({ id: 'migration', file: migrationPathOf(feature, migrationId, migrationName), content: migrationContent(feature, migrationId, migrationName, tables, bridges) });
    if (!only || only.module === true) {
        files.push({ id: 'module', file: modulePathOf(feature), content: moduleContent(feature, importsOf(feature, layout, modulePathOf(feature))) });
    }
    // A stable sort: the files of a kind stay in the order of the tables
    return files.map((file, index) => ({ file, index })).sort((a, b) => RANK[a.file.id] - RANK[b.file.id] || a.index - b.index).map(item => item.file);
}

/** The files of the module of one table (what `generate module <Name>` writes). */
export function planModule(spec: ModuleSpec, layout: Layout = { imports: 'alias' }, e2eMount: 'app' | 'inline' = 'app'): GeneratedFile[] {
    return planFeature(featureOfTable(spec), layout, e2eMount);
}

//*************************************** */
//   Writing
//*************************************** */

/** What writeModule did with each file. */
export interface WriteResult {
    written: string[];
    /** The files that already existed (never overwritten) */
    kept: string[];
}

/** Writes the files under [root]. A file that exists is kept. With [dryRun] nothing is written (the result says what would be). */
export function writeModule(root: string, files: GeneratedFile[], dryRun = false): WriteResult {
    const result: WriteResult = { written: [], kept: [] };
    for (const { file, content } of files) {
        const target = path.join(root, file);
        // A migration of the module that exists with another id is the same migration: never write a second table
        const sameMigration = file.includes('/migrations/') && fs.existsSync(path.dirname(target))
            && fs.readdirSync(path.dirname(target)).some(name => name.endsWith(`-${path.basename(file).split('-').slice(1).join('-')}`));
        if (fs.existsSync(target) || sameMigration) {
            result.kept.push(file);
            continue;
        }
        if (!dryRun) {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, content);
        }
        result.written.push(file);
    }
    return result;
}

/** The anchors of src/appModules.ts where a generated module is added (they are comments). */
export const IMPORTS_ANCHOR = '// tenshi:generated-imports';
export const MODULES_ANCHOR = '// tenshi:generated-modules';

/**
 * Adds the module to APP_MODULES in [appModulesFile]: its import above the first anchor, and the module above the second
 * one. Returns false when it was there (nothing is written twice). With [dryRun] nothing is written.
 */
export function registerModule(appModulesFile: string, spec: { name: string; folder: string }, dryRun = false): boolean {
    const text = fs.readFileSync(appModulesFile, 'utf8');
    const name = `${camelOf(spec.name)}Module`;
    if (new RegExp(`\\b${name}\\b`).test(text)) return false;
    if (!text.includes(IMPORTS_ANCHOR) || !text.includes(MODULES_ANCHOR)) {
        throw new Error(`${appModulesFile} has no "${IMPORTS_ANCHOR}" and "${MODULES_ANCHOR}" lines: add ${name} to APP_MODULES by hand`);
    }
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const importLine = `import { ${name} } from '@modules/${spec.folder}/${spec.name}Module';`;
    if (!dryRun) {
        fs.writeFileSync(appModulesFile, text
            .replace(IMPORTS_ANCHOR, `${importLine}${eol}${IMPORTS_ANCHOR}`)
            .replace(MODULES_ANCHOR, `${name},${eol}    ${MODULES_ANCHOR}`));
    }
    return true;
}
