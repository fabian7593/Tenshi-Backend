import fs from 'fs';
import {
    CRUD_ACTIONS, EndpointSpec, FIELD_TYPES, FeatureSpec, FieldSpec, FieldType, HTTP_METHODS, HttpMethod, IndexSpec, ModuleSpec,
    LIST_TYPE, ListSpec, MEMBER_ACCESS, MemberAccess, NamesSpec, ON_DELETE_ACTIONS, OnDelete, PermissionSpec, RESERVED_ENDPOINT_NAMES, RESERVED_FIELDS, BridgeSpec, fieldDetail,
    foreignKeyName, indexName, listProblem, listsOf, memberAccessOf, memberAccessProblem, optionsProblem, parseFields, pascalOf, planLimitProblem, plural, snakeOf, tableOf, uniqueProblem,
} from './ModuleGenerator';
import { LabelsSpec, PermissionTextsSpec } from './PermissionTexts';
import { SUPPORTED_LANGUAGES } from '../tenshi/i18n/Languages';

/*
    The spec of a feature: a small JSON file that describes what to build, and Spec.ts turns it into the FeatureSpec
    the generator writes (automation/ModuleGenerator.ts). npm run tenshi generate -- --spec <file.json>.

    {
      "module": "tasks",                          the folder of the module, and its name in MODULES (lowercase)
      "name": "Tasks",                            optional: the name of its files (TasksModule.ts); default: the module in PascalCase
      "description": "A list of tasks",
      "tenant": false,                            the tables belong to an organization (multi-tenant); a table can say it too
      "personal": false,                          each row belongs to the person who creates it: a client only reaches its own; a table can say it too
      "memberAccess": "read",                     what the members of a company do with the rows of its tables: none, read (the default), edit or full;
                                                  a table can say its own. A table without an owner accepts none (the default) or read, for every account
      "tables": [
        { "name": "TaskList", "fields": [ { "name": "title", "type": "string", "required": true, "unique": false, "index": false },
                                          "notes:text?",
                                          { "name": "status", "type": "options", "options": ["pending", "paid"] },     fixed values, part of the code
                                          { "name": "kind", "type": "list", "list": "TASK_KIND" } ],                   a list the platform edits on a screen
          "indexes": [ { "fields": ["title"], "unique": true } ],
          "labels": { "en": "task lists", "es": "listas de tareas" },           optional: its plural noun by language, for the names of its permissions
          "memberAccess": "edit",                                               optional: see above
          "planLimit": "task_lists_per_month" }                                 optional: each new row counts against this limit of the plan ("task_lists" = the ones that exist)
      ],
      "relations": [
        { "type": "one-to-many", "parent": "TaskList", "child": "Task", "field": "list_id", "required": true, "onDelete": "CASCADE" },
        { "type": "many-to-many", "left": "Product", "right": "Tag", "table": "product_tags", "onDelete": "CASCADE" }
      ],
      "endpoints": [
        { "table": "Task", "name": "complete", "method": "POST", "path": "complete", "action": "COMPLETE",
          "grantTo": ["admin"], "description": "...", "body": { "note": "string?" }, "response": { "done": "boolean" }, "audited": true }
      ],
      "permissions": [ { "key": "task.approve", "description": "...", "grantTo": ["admin"],
                         "texts": { "es": { "name": "Aprobar tareas", "description": "..." } } } ],     optional, also in an endpoint
      "auditedActions": ["task.reopened"],
      "lists": [ { "type": "TASK_KIND", "names": { "en": "Kinds of task", "es": "Tipos de tarea" },              optional: its name for people and
                   "items": ["Call", { "en": "Visit", "es": "Visita" }] } ]                                      the options it starts with
    }

    The JSON Schema of this file is automation/specs/tenshi-spec.schema.json (editors and LLMs). Every mistake
    of the spec is reported together, with the path of the key that has it.
*/

/** The spec has mistakes: [problems] lists all of them. */
export class SpecError extends Error {
    constructor(public readonly problems: string[]) {
        super(`The spec is not valid:\n${problems.map(problem => `  - ${problem}`).join('\n')}`);
        this.name = 'SpecError';
    }
}

/** The keys each object of the spec accepts (the JSON Schema file lists the same ones). */
export const SPEC_KEYS = {
    spec: ['$schema', 'module', 'name', 'description', 'tenant', 'personal', 'memberAccess', 'tables', 'relations', 'endpoints', 'permissions', 'auditedActions', 'lists'],
    table: ['name', 'description', 'tenant', 'personal', 'memberAccess', 'planLimit', 'fields', 'indexes', 'labels'],
    field: ['name', 'type', 'required', 'unique', 'index', 'options', 'list'],
    list: ['type', 'names', 'items'],
    index: ['fields', 'unique'],
    oneToMany: ['type', 'parent', 'child', 'field', 'required', 'onDelete'],
    manyToMany: ['type', 'left', 'right', 'table', 'name', 'onDelete'],
    endpoint: ['table', 'name', 'method', 'path', 'action', 'grantTo', 'description', 'body', 'response', 'audited', 'texts'],
    permission: ['key', 'module', 'actions', 'description', 'grantTo', 'texts'],
    text: ['name', 'description'],
} as const;

const ROLES = ['admin', 'client', 'owner'] as const;
const MAX_IDENTIFIER = 64;
/** The paths the CRUD uses: an extra endpoint cannot take them. */
const CRUD_PATHS = ['get', 'get_all', 'add', 'edit', 'delete', 'add_multiple', 'edit_multiple', 'edit_multiple_by_ids', 'delete_multiple'];
const PERMISSION_KEY = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+){1,4}$/;

type Raw = Record<string, any>;

const isObject = (value: unknown): value is Raw => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = (items: readonly string[]) => items.join(', ');

/** Collects the problems of a spec while it is read. */
class Reader {
    readonly problems: string[] = [];

    problem(where: string, text: string): void {
        this.problems.push(where === '' ? text : `${where}: ${text}`);
    }

    /** [value] as an object whose keys are in [allowed]; null (and a problem) otherwise. */
    object(value: unknown, where: string, allowed: readonly string[]): Raw | null {
        if (!isObject(value)) {
            this.problem(where, 'must be an object');
            return null;
        }
        for (const key of Object.keys(value)) {
            if (!allowed.includes(key)) this.problem(`${where}.${key}`.replace(/^\./, ''), `is not a key of this object (use ${list(allowed)})`);
        }
        return value;
    }

    array(value: unknown, where: string, required: boolean): any[] | null {
        if (value === undefined && !required) return null;
        if (!Array.isArray(value)) {
            this.problem(where, 'must be a list');
            return null;
        }
        return value;
    }

    text(value: unknown, where: string, pattern: RegExp, hint: string, fallback?: string): string | null {
        if (value === undefined && fallback !== undefined) return fallback;
        if (typeof value !== 'string' || !pattern.test(value)) {
            this.problem(where, `must be ${hint}${value === undefined ? ' (it is missing)' : ` (it is ${JSON.stringify(value)})`}`);
            return null;
        }
        return value;
    }

    bool(value: unknown, where: string, fallback: boolean): boolean {
        if (value === undefined) return fallback;
        if (typeof value !== 'boolean') {
            this.problem(where, 'must be true or false');
            return fallback;
        }
        return value;
    }

    oneOf<T extends string>(value: unknown, where: string, allowed: readonly T[], fallback: T, normalize: (text: string) => string = text => text): T {
        if (value === undefined) return fallback;
        const text = typeof value === 'string' ? normalize(value) : '';
        if (!(allowed as readonly string[]).includes(text)) {
            this.problem(where, `must be one of ${list(allowed)} (it is ${JSON.stringify(value)})`);
            return fallback;
        }
        return text as T;
    }

    roles(value: unknown, where: string, fallback: Array<'admin' | 'client' | 'owner'>): Array<'admin' | 'client' | 'owner'> {
        if (value === undefined) return fallback;
        if (!Array.isArray(value) || value.some(role => !(ROLES as readonly string[]).includes(role))) {
            this.problem(where, `must be a list with ${list(ROLES)}`);
            return fallback;
        }
        return [...new Set(value)] as Array<'admin' | 'client' | 'owner'>;
    }
}

const FIELD_NAME = /^[a-z][a-z0-9_]{0,40}$/;
const ENTITY_NAME = /^[A-Z][A-Za-z0-9]{0,40}$/;

/** What an options or a list field has besides its type, or null when it is wrong (the problem is reported). */
function readDetail(reader: Reader, object: Raw, type: FieldType, where: string): Pick<FieldSpec, 'options' | 'list'> | null {
    const wrong = [['options', optionsProblem], ['list', listProblem]] as const;
    let valid = true;
    for (const [key, problemOf] of wrong) {
        const problem = type === key ? problemOf(object[key]) : object[key] === undefined ? null : `is only for a field of the type ${key}`;
        if (problem === null) continue;
        reader.problem(`${where}.${key}`, problem);
        valid = false;
    }
    if (!valid) return null;
    return type === 'options' ? { options: [...object.options] } : type === 'list' ? { list: object.list } : {};
}

/** "unique": true (inside each organization or person), "everywhere" (in the whole application) or false. */
function readUnique(reader: Reader, value: unknown, where: string): { unique: boolean; everywhere?: true } {
    if (value === 'everywhere') return { unique: true, everywhere: true };
    if (value !== undefined && typeof value !== 'boolean') {
        reader.problem(where, 'must be true, false or "everywhere"');
        return { unique: false };
    }
    return { unique: value === true };
}

/** A field of a table: an object, or the text "name:type" with "?" optional and "!" unique. */
function readField(reader: Reader, value: unknown, where: string): FieldSpec | null {
    if (typeof value === 'string') {
        try {
            const parsed = parseFields(value);
            if (parsed.length !== 1) throw new Error(`write one field per item, as name:type (it has ${parsed.length})`);
            return parsed[0];
        } catch (error) {
            reader.problem(where, (error as Error).message);
            return null;
        }
    }
    const object = reader.object(value, where, SPEC_KEYS.field);
    if (object === null) return null;
    const name = reader.text(object.name, `${where}.name`, FIELD_NAME, 'lowercase letters, digits and _, starting with a letter');
    const type = reader.oneOf<FieldType>(object.type, `${where}.type`, FIELD_TYPES, 'string');
    if (object.type === undefined) reader.problem(`${where}.type`, `is missing (use one of ${list(FIELD_TYPES)})`);
    const required = reader.bool(object.required, `${where}.required`, true);
    const unique = readUnique(reader, object.unique, `${where}.unique`);
    const index = reader.bool(object.index, `${where}.index`, false);
    const detail = readDetail(reader, object, type, where);
    if (name === null || detail === null) return null;
    if (RESERVED_FIELDS.includes(name)) {
        reader.problem(`${where}.name`, `"${name}" is written by the generator: use another name`);
        return null;
    }
    if (type === 'boolean' && object.required === false) {
        reader.problem(`${where}.required`, `"${name}" is a boolean: it is always true or false, it cannot be optional`);
    }
    const notUnique = unique.unique ? uniqueProblem(name, type) : null;
    if (notUnique !== null) reader.problem(`${where}.unique`, notUnique);
    return { name, type, nullable: !required && type !== 'boolean', ...unique, ...(index ? { index: true } : {}), ...detail };
}

/** The fields of an endpoint: { "note": "string?" } or ["note:string?"]. Any name is allowed (the response has "id"). */
function readLooseFields(reader: Reader, value: unknown, where: string): FieldSpec[] {
    if (value === undefined) return [];
    const entries: Array<[string, unknown]> = Array.isArray(value)
        ? value.map((item): [string, unknown] => {
            const match = typeof item === 'string' ? /^([a-z][a-z0-9_]*):(.*)$/.exec(item) : null;
            return match ? [match[1], match[2]] : ['', item];
        })
        : isObject(value) ? Object.entries(value) : [['', value]];
    const fields: FieldSpec[] = [];
    entries.forEach(([name, type], index) => {
        const here = Array.isArray(value) ? `${where}[${index}]` : name === '' ? where : `${where}.${name}`;
        const match = typeof type === 'string' ? /^([a-z]+)(\?)?(?:=(.*))?$/.exec(type) : null;
        if (!FIELD_NAME.test(name) || !match || !(FIELD_TYPES as readonly string[]).includes(match[1])) {
            reader.problem(here, `must be a field name with its type: ${list(FIELD_TYPES)} ("?" after the type = optional), like { "note": "string?" }`);
        } else if (fields.some(field => field.name === name)) {
            reader.problem(here, `"${name}" is written twice`);
        } else {
            try {
                fields.push({ name, type: match[1] as FieldType, nullable: match[2] === '?', unique: false, ...fieldDetail(name, match[1] as FieldType, match[3]) });
            } catch (error) {
                reader.problem(here, (error as Error).message);
            }
        }
    });
    return fields;
}

function readIndex(reader: Reader, value: unknown, where: string): IndexSpec | null {
    const object = reader.object(value, where, SPEC_KEYS.index);
    if (object === null) return null;
    const fields = reader.array(object.fields, `${where}.fields`, true);
    const unique = readUnique(reader, object.unique, `${where}.unique`);
    if (fields === null) return null;
    if (fields.length === 0 || fields.some(field => typeof field !== 'string')) {
        reader.problem(`${where}.fields`, 'must list the names of the columns of the index');
        return null;
    }
    return { fields, ...unique };
}

/** "labels" of a table: its plural noun in the languages the spec gives. */
function readLabels(reader: Reader, value: unknown, where: string): LabelsSpec {
    if (value === undefined) return {};
    const object = reader.object(value, where, SUPPORTED_LANGUAGES);
    const labels: LabelsSpec = {};
    for (const language of SUPPORTED_LANGUAGES) {
        if (object?.[language] === undefined) continue;
        const label = reader.text(object[language], `${where}.${language}`, /^\S(.{0,58}\S)?$/, 'the plural noun of the table in that language, up to 60 characters');
        if (label !== null) labels[language] = label;
    }
    return labels;
}

/** "texts" of an endpoint or a permission: its name and description for people, in the languages the spec gives. */
function readTexts(reader: Reader, value: unknown, where: string): PermissionTextsSpec {
    if (value === undefined) return {};
    const object = reader.object(value, where, SUPPORTED_LANGUAGES);
    const texts: PermissionTextsSpec = {};
    for (const language of SUPPORTED_LANGUAGES) {
        if (object?.[language] === undefined) continue;
        const text = reader.object(object[language], `${where}.${language}`, SPEC_KEYS.text);
        if (text === null) continue;
        const name = reader.text(text.name, `${where}.${language}.name`, /^\S(.{0,78}\S)?$/, 'a text of up to 80 characters');
        const description = reader.text(text.description, `${where}.${language}.description`, /^\S(.{0,498}\S)?$/, 'a text of up to 500 characters');
        if (name !== null && description !== null) texts[language] = { name, description };
    }
    return texts;
}

const hasKeys = (value: object): boolean => Object.keys(value).length > 0;

function readTable(reader: Reader, value: unknown, where: string, moduleTenant: boolean, modulePersonal: boolean, moduleAccess: MemberAccess | undefined, folder: string): ModuleSpec | null {
    const object = reader.object(value, where, SPEC_KEYS.table);
    if (object === null) return null;
    const name = reader.text(object.name, `${where}.name`, ENTITY_NAME, 'the class of the entity in PascalCase (Task, ProductCategory)');
    const tenant = reader.bool(object.tenant, `${where}.tenant`, moduleTenant);
    const personal = reader.bool(object.personal, `${where}.personal`, modulePersonal);
    const accessProblem = memberAccessProblem(object.memberAccess, { tenant, personal });
    if (accessProblem !== null) reader.problem(`${where}.memberAccess`, accessProblem);
    // The one of the module goes to the tables that can have it: a personal table, or a shared one with "edit", keeps its own default
    const memberAccess = accessProblem !== null ? undefined
        : (object.memberAccess as MemberAccess | undefined) ?? (memberAccessProblem(moduleAccess, { tenant, personal }) === null ? moduleAccess : undefined);
    const limitProblem = planLimitProblem(object.planLimit);
    if (limitProblem !== null) reader.problem(`${where}.planLimit`, limitProblem);
    const fieldItems = reader.array(object.fields, `${where}.fields`, true) ?? [];
    const fields: FieldSpec[] = [];
    fieldItems.forEach((item, index) => {
        const field = readField(reader, item, `${where}.fields[${index}]`);
        if (field === null) return;
        if (fields.some(other => other.name === field.name)) reader.problem(`${where}.fields[${index}]`, `"${field.name}" is written twice`);
        else fields.push(field);
    });
    const indexItems = reader.array(object.indexes, `${where}.indexes`, false) ?? [];
    const indexes = indexItems.map((item, index) => readIndex(reader, item, `${where}.indexes[${index}]`)).filter((item): item is IndexSpec => item !== null);
    const labels = readLabels(reader, object.labels, `${where}.labels`);
    if (name === null) return null;
    return {
        name, folder, tenant, ...(personal ? { personal: true } : {}), fields, ...(indexes.length > 0 ? { indexes } : {}), ...(hasKeys(labels) ? { labels } : {}),
        ...(memberAccess !== undefined ? { memberAccess } : {}), ...(limitProblem === null && typeof object.planLimit === 'string' ? { planLimit: object.planLimit } : {}),
    };
}

function readEndpoint(reader: Reader, value: unknown, where: string, tables: ModuleSpec[]): { table: ModuleSpec; endpoint: EndpointSpec } | null {
    const object = reader.object(value, where, SPEC_KEYS.endpoint);
    if (object === null) return null;
    const tableName = reader.text(object.table, `${where}.table`, ENTITY_NAME, 'the name of one of the tables');
    const table = tables.find(candidate => candidate.name === tableName);
    if (tableName !== null && !table) reader.problem(`${where}.table`, `"${tableName}" is not a table of the spec (${list(tables.map(item => item.name))})`);
    const name = reader.text(object.name, `${where}.name`, /^[a-z][A-Za-z0-9]{0,40}$/, 'a camelCase name (complete, markAsDone)');
    if (name !== null && RESERVED_ENDPOINT_NAMES.includes(name)) reader.problem(`${where}.name`, `"${name}" is the name of a function of the generic controller: use another name`);
    const method = reader.oneOf<HttpMethod>(object.method, `${where}.method`, HTTP_METHODS, 'POST', text => text.toUpperCase());
    const path = reader.text(object.path, `${where}.path`, /^[a-z][a-z0-9_]*(\/[a-z][a-z0-9_]*)*$/, 'lowercase words split by / (complete, items/report)', name === null ? 'x' : snakeOf(name));
    if (path !== null && CRUD_PATHS.includes(path)) reader.problem(`${where}.path`, `"${path}" is a route of the CRUD of the table`);
    const action = reader.text(object.action, `${where}.action`, /^[A-Z][A-Z0-9_]*$/, 'UPPER_SNAKE_CASE (COMPLETE)', name === null ? 'X' : snakeOf(name).toUpperCase());
    if (action !== null && (CRUD_ACTIONS as readonly string[]).includes(action)) reader.problem(`${where}.action`, `"${action}" is an action of the CRUD of the table`);
    const description = typeof object.description === 'string' ? object.description : '';
    if (object.description !== undefined && typeof object.description !== 'string') reader.problem(`${where}.description`, 'must be a text');
    // Like the CRUD of its table: who reaches the rows reaches what is done with them
    const needed: MemberAccess = method === 'GET' ? 'read' : method === 'DELETE' ? 'full' : 'edit';
    const byMembers = table !== undefined && (table.personal === true || MEMBER_ACCESS.indexOf(memberAccessOf(table)) >= MEMBER_ACCESS.indexOf(needed));
    const grantTo = reader.roles(object.grantTo, `${where}.grantTo`,
        [...(table?.tenant ? ['admin', 'owner'] as const : ['admin'] as const), ...(byMembers ? ['client'] as const : [])]);
    const audited = reader.bool(object.audited, `${where}.audited`, false);
    const body = readLooseFields(reader, object.body, `${where}.body`);
    const response = readLooseFields(reader, object.response, `${where}.response`);
    const texts = readTexts(reader, object.texts, `${where}.texts`);
    if (!table || name === null || path === null || action === null) return null;
    return { table, endpoint: { name, method, path, action, grantTo, description, body, response, audited, ...(hasKeys(texts) ? { texts } : {}) } };
}

function readPermission(reader: Reader, value: unknown, where: string): PermissionSpec | null {
    const object = reader.object(value, where, SPEC_KEYS.permission);
    if (object === null) return null;
    const description = typeof object.description === 'string' ? object.description : '';
    const grantTo = reader.roles(object.grantTo, `${where}.grantTo`, ['admin']);
    const texts = readTexts(reader, object.texts, `${where}.texts`);
    const withTexts = hasKeys(texts) ? { texts } : {};
    if (object.key !== undefined) {
        if (object.module !== undefined || object.actions !== undefined) reader.problem(where, 'use "key" or "module" with "actions", not both');
        const key = reader.text(object.key, `${where}.key`, PERMISSION_KEY, 'lowercase words split by dots (task.approve)');
        return key === null ? null : { key, description, grantTo, ...withTexts };
    }
    const module = reader.text(object.module, `${where}.module`, /^[A-Z][A-Z0-9_]*$/, 'UPPER_SNAKE_CASE (TASK) — or use "key"');
    const actions = reader.array(object.actions, `${where}.actions`, true);
    if (actions !== null && (actions.length === 0 || actions.some(action => typeof action !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(action)))) {
        reader.problem(`${where}.actions`, 'must list actions in UPPER_SNAKE_CASE (APPROVE)');
        return null;
    }
    return module === null || actions === null ? null : { module, actions, description, grantTo, ...withTexts };
}

const MAX_LIST_NAME = 100;

/** The name of a list or of one of its options, by language. A text alone is its English name. */
function readNames(reader: Reader, value: unknown, where: string): NamesSpec | null {
    if (typeof value === 'string') return readNames(reader, { en: value }, where);
    const object = reader.object(value, where, SUPPORTED_LANGUAGES);
    if (object === null) return null;
    const names: NamesSpec = {};
    for (const language of SUPPORTED_LANGUAGES) {
        if (object[language] === undefined) continue;
        if (typeof object[language] !== 'string' || object[language].trim() === '' || object[language].trim().length > MAX_LIST_NAME) {
            reader.problem(`${where}.${language}`, `must be a name of up to ${MAX_LIST_NAME} characters`);
        } else names[language] = object[language].trim();
    }
    if (Object.keys(names).length > 0) return names;
    reader.problem(where, 'needs a name, or a name by language like { "en": "Dog", "es": "Perro" }');
    return null;
}

/** The lists of the UDC the module declares: only the ones its fields use. */
function readLists(reader: Reader, raw: unknown, tables: ModuleSpec[]): ListSpec[] {
    const used = listsOf(tables);
    const lists: ListSpec[] = [];
    (reader.array(raw, 'lists', false) ?? []).forEach((item, index) => {
        const where = `lists[${index}]`;
        const object = reader.object(item, where, SPEC_KEYS.list);
        if (object === null) return;
        const type = reader.text(object.type, `${where}.type`, LIST_TYPE, 'capital letters, digits and _ (PET_KIND)');
        const names = object.names === undefined ? undefined : readNames(reader, object.names, `${where}.names`);
        const items = (reader.array(object.items, `${where}.items`, false) ?? []).map((option, at) => readNames(reader, option, `${where}.items[${at}]`));
        if (type === null) return;
        if (!used.includes(type)) reader.problem(`${where}.type`, `no field uses ${type}: give it a field like { "name": "kind", "type": "list", "list": "${type}" }`);
        if (lists.some(list => list.type === type)) reader.problem(`${where}.type`, `${type} is written twice`);
        lists.push({ type, ...(names ? { names } : {}), items: items.filter((option): option is NamesSpec => option !== null) });
    });
    return lists;
}

/** The relations: the foreign keys they add to the tables, and the bridge tables. */
function applyRelations(reader: Reader, raw: unknown, tables: ModuleSpec[]): BridgeSpec[] {
    const bridges: BridgeSpec[] = [];
    const items = reader.array(raw, 'relations', false) ?? [];
    items.forEach((item, index) => {
        const where = `relations[${index}]`;
        if (!isObject(item)) {
            reader.problem(where, 'must be an object');
            return;
        }
        const kind = typeof item.type === 'string' ? item.type.toLowerCase() : '';
        const named = (key: string): ModuleSpec | null => {
            const found = tables.find(table => table.name === item[key]);
            if (!found) reader.problem(`${where}.${key}`, `must be the name of a table of the spec (${list(tables.map(table => table.name))}) (it is ${JSON.stringify(item[key])})`);
            return found ?? null;
        };
        if (kind === 'one-to-many' || kind === '1-n') {
            reader.object(item, where, SPEC_KEYS.oneToMany);
            const parent = named('parent');
            const child = named('child');
            const required = reader.bool(item.required, `${where}.required`, true);
            const onDelete = reader.oneOf<OnDelete>(item.onDelete, `${where}.onDelete`, ON_DELETE_ACTIONS, required ? 'RESTRICT' : 'SET NULL', text => text.toUpperCase());
            const field = reader.text(item.field, `${where}.field`, FIELD_NAME, 'lowercase letters, digits and _ (list_id)', parent ? `${snakeOf(parent.name)}_id` : 'parent_id');
            if (!parent || !child || field === null) return;
            if (parent === child) {
                reader.problem(where, `${parent.name} cannot refer to itself (a tree is not supported by the generator: write that column by hand)`);
            } else if (onDelete === 'SET NULL' && required) {
                reader.problem(`${where}.onDelete`, '"SET NULL" needs "required": false (the column must accept null)');
            } else if (RESERVED_FIELDS.includes(field) || child.fields.some(other => other.name === field)) {
                reader.problem(`${where}.field`, `${child.name} already has a column "${field}": use another name`);
            } else if (parent.tenant && !child.tenant) {
                reader.problem(where, `${child.name} is not of an organization but refers to ${parent.name}, which is: a row could point to another organization`);
            } else if (parent.personal && !child.personal) {
                reader.problem(where, `${child.name} is not of a person ("personal") but refers to ${parent.name}, which is: a row could point to the one of another person`);
            } else {
                child.fields.push({ name: field, type: 'int', nullable: !required, unique: false, references: { entity: parent.name, onDelete } });
            }
        } else if (kind === 'many-to-many' || kind === 'n-n') {
            reader.object(item, where, SPEC_KEYS.manyToMany);
            const left = named('left');
            const right = named('right');
            const onDelete = reader.oneOf<OnDelete>(item.onDelete, `${where}.onDelete`, ON_DELETE_ACTIONS, 'CASCADE', text => text.toUpperCase());
            if (!left || !right) return;
            if (left === right) {
                reader.problem(where, `${left.name} cannot be related to itself with a bridge table: write it by hand`);
                return;
            }
            const table = reader.text(item.table, `${where}.table`, /^[a-z][a-z0-9_]{0,50}$/, 'the bridge table in snake_case (product_tags)', `${snakeOf(left.name)}_${plural(snakeOf(right.name))}`);
            const name = reader.text(item.name, `${where}.name`, ENTITY_NAME, 'the class of the bridge entity in PascalCase (ProductTag)', `${left.name}${right.name}`);
            if (table === null || name === null) return;
            bridges.push({
                name, table, onDelete,
                left: { entity: left.name, column: `${snakeOf(left.name)}_id` },
                right: { entity: right.name, column: `${snakeOf(right.name)}_id` },
            });
        } else {
            reader.problem(`${where}.type`, `must be "one-to-many" (1-N) or "many-to-many" (N-N) (it is ${JSON.stringify(item.type)})`);
        }
    });
    return bridges;
}

/** Reports the tables that refer to each other in a circle (the tests and the migration need an order). */
function checkCircles(reader: Reader, tables: ModuleSpec[]): void {
    const byName = new Map(tables.map(table => [table.name, table]));
    const state = new Map<string, 'visiting' | 'done'>();
    const visit = (name: string, trail: string[]): boolean => {
        if (state.get(name) === 'done') return false;
        if (state.get(name) === 'visiting') {
            reader.problem('relations', `the tables refer to each other in a circle: ${[...trail.slice(trail.indexOf(name)), name].join(' -> ')}`);
            return true;
        }
        state.set(name, 'visiting');
        for (const field of byName.get(name)?.fields ?? []) {
            if (field.references && visit(field.references.entity, [...trail, name])) return true;
        }
        state.set(name, 'done');
        return false;
    };
    tables.some(table => visit(table.name, []));
}

/** The names that MariaDB limits (index, constraint and table names are at most 64 characters). */
function checkNameLengths(reader: Reader, tables: ModuleSpec[], bridges: BridgeSpec[]): void {
    const names: string[] = [];
    for (const table of tables) {
        const tableName = tableOf(table);
        names.push(tableName);
        table.fields.forEach(field => {
            if (field.unique) names.push(indexName(tableName, [field.name], true));
            if (field.index) names.push(indexName(tableName, [field.name], false));
            if (field.references) names.push(foreignKeyName(tableName, field.name));
        });
        (table.indexes ?? []).forEach(index => names.push(indexName(tableName, index.fields, index.unique)));
    }
    for (const bridge of bridges) {
        names.push(bridge.table, foreignKeyName(bridge.table, bridge.left.column), foreignKeyName(bridge.table, bridge.right.column), indexName(bridge.table, [bridge.right.column], false));
    }
    names.filter(name => name.length > MAX_IDENTIFIER).forEach(name => reader.problem('', `the name "${name}" is longer than ${MAX_IDENTIFIER} characters (MariaDB's limit): use shorter names`));
}

/** The names of the tables, the entities and the bridges must not collide with each other. */
function checkUniqueNames(reader: Reader, tables: ModuleSpec[], bridges: BridgeSpec[]): void {
    const seen = new Map<string, string>();
    const claim = (kind: string, name: string, owner: string) => {
        const key = `${kind}:${name}`;
        const before = seen.get(key);
        if (before !== undefined) reader.problem('', `${kind} "${name}" is used by ${before} and by ${owner}`);
        else seen.set(key, owner);
    };
    tables.forEach(table => {
        claim('entity', table.name, `the table ${table.name}`);
        claim('table', tableOf(table), `the table ${table.name}`);
    });
    bridges.forEach(bridge => {
        claim('entity', bridge.name, `the bridge ${bridge.name}`);
        claim('table', bridge.table, `the bridge ${bridge.name}`);
    });
}

/**
 * The spec (the parsed JSON) as the FeatureSpec the generator writes. Throws SpecError with every mistake of it.
 */
export function parseSpec(input: unknown): FeatureSpec {
    const reader = new Reader();
    const root = reader.object(input, '', SPEC_KEYS.spec);
    if (root === null) throw new SpecError(reader.problems);

    const folder = reader.text(root.module, 'module', /^[a-z][a-z0-9_-]{0,40}$/, 'the folder of the module: lowercase letters, digits, _ or - (tasks)') ?? 'module';
    const name = reader.text(root.name, 'name', ENTITY_NAME, 'PascalCase (Tasks)', pascalOf(folder)) ?? pascalOf(folder);
    const description = root.description === undefined ? name : String(root.description);
    if (root.description !== undefined && typeof root.description !== 'string') reader.problem('description', 'must be a text');
    const tenant = reader.bool(root.tenant, 'tenant', false);
    const personal = reader.bool(root.personal, 'personal', false);
    const moduleAccess = root.memberAccess === undefined ? undefined : reader.oneOf<MemberAccess>(root.memberAccess, 'memberAccess', MEMBER_ACCESS, 'none');

    const tableItems = reader.array(root.tables, 'tables', true) ?? [];
    if (Array.isArray(root.tables) && tableItems.length === 0) reader.problem('tables', 'needs at least one table');
    const tables = tableItems.map((item, index) => readTable(reader, item, `tables[${index}]`, tenant, personal, moduleAccess, folder)).filter((item): item is ModuleSpec => item !== null);
    if (moduleAccess !== undefined && tables.length > 0 && !tables.some(table => table.memberAccess !== undefined)) {
        reader.problem('memberAccess', `"${moduleAccess}" is for no table of the spec: ${memberAccessProblem(moduleAccess, { tenant: tables[0].tenant, personal: tables[0].personal === true }) ?? 'take it away'}`);
    }
    const bridges = applyRelations(reader, root.relations, tables);

    tables.forEach(table => {
        if (table.fields.length === 0) reader.problem(`table ${table.name}`, 'has no field: write at least one');
        (table.indexes ?? []).forEach((index, position) => index.fields.forEach(field => {
            if (!table.fields.some(other => other.name === field) && field !== 'tenant_id' && field !== 'user_id') {
                reader.problem(`table ${table.name} indexes[${position}]`, `"${field}" is not a column of the table`);
            }
        }));
    });

    const endpoints = (reader.array(root.endpoints, 'endpoints', false) ?? [])
        .map((item, index) => readEndpoint(reader, item, `endpoints[${index}]`, tables))
        .filter((item): item is { table: ModuleSpec; endpoint: EndpointSpec } => item !== null);
    endpoints.forEach(({ table, endpoint }) => {
        const own = table.endpoints ?? [];
        if (own.some(other => other.name === endpoint.name)) reader.problem('endpoints', `${table.name} has two endpoints named "${endpoint.name}"`);
        else if (own.some(other => other.method === endpoint.method && other.path === endpoint.path)) reader.problem('endpoints', `${table.name} has two endpoints for ${endpoint.method} ${endpoint.path}`);
        else if (own.some(other => other.action === endpoint.action)) reader.problem('endpoints', `${table.name} has two endpoints with the action "${endpoint.action}"`);
        else table.endpoints = [...own, endpoint];
    });

    const permissions = (reader.array(root.permissions, 'permissions', false) ?? [])
        .map((item, index) => readPermission(reader, item, `permissions[${index}]`))
        .filter((item): item is PermissionSpec => item !== null);
    const auditedItems = reader.array(root.auditedActions, 'auditedActions', false) ?? [];
    const auditedActions: string[] = [];
    auditedItems.forEach((action, index) => {
        if (typeof action !== 'string' || !/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/.test(action)) reader.problem(`auditedActions[${index}]`, 'must be an action like "task.reopened" (lowercase words split by dots)');
        else auditedActions.push(action);
    });

    const lists = readLists(reader, root.lists, tables);
    checkCircles(reader, tables);
    checkUniqueNames(reader, tables, bridges);
    checkNameLengths(reader, tables, bridges);
    if (reader.problems.length > 0) throw new SpecError(reader.problems);
    return { folder, name, description, tables, bridges, permissions, auditedActions, ...(lists.length > 0 ? { lists } : {}) };
}

/** Reads the file [file] and parses it. Throws SpecError (also for a file that is not JSON). */
export function readSpecFile(file: string): { raw: any; feature: FeatureSpec } {
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        throw new SpecError([`the file ${file} cannot be read`]);
    }
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch (error) {
        throw new SpecError([`${file} is not valid JSON (${(error as Error).message})`]);
    }
    return { raw, feature: parseSpec(raw) };
}
