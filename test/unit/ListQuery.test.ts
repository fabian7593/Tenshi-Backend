import { And, Between, Equal, In, LessThanOrEqual, Like, MoreThanOrEqual } from 'typeorm';
import {
    ListSpec, announceListWarnings, applyListQuery, defineListSpec, likePattern, listOrder, listQueryParameters, listRows, listSql, listWhere,
    pageInMemory, parseListQuery, withListQuery,
} from '@TenshiJS/generics/ListQuery';
import { memoryListOf } from '@TenshiJS/helpers/RequestParams';

/*
    The convention of the lists (sort, order, q, filters) without a database: what is allowed, what is refused, and
    the three ways the checked query reaches the data (TypeORM options, a query builder, SQL parameters, rows in memory).
*/

const SPEC: ListSpec = defineListSpec({
    sort: ['name', 'created_date', 'level'],
    defaultSort: { column: 'created_date', order: 'desc' },
    search: ['name', 'email'],
    filters: { status: 'eq', level: 'number', active: 'bool', created_date: 'date' },
});

/** What a request asked that the list ignores (it never throws: a minor version does not answer 400 for it). */
const ignored = (query: Record<string, unknown>, spec: ListSpec = SPEC): string[] => parseListQuery(query, spec).warnings;

describe('defineListSpec', () => {
    it('only accepts plain columns, a default sort that can be sorted, and filters that do not take the names of the convention', () => {
        expect(() => defineListSpec({ sort: ['name; DROP TABLE users'] })).toThrow(/identifier/i);
        expect(() => defineListSpec({ sort: ['a'], search: ['b c'] })).toThrow();
        expect(() => defineListSpec({ sort: ['a'], defaultSort: { column: 'b', order: 'asc' } })).toThrow(/defaultSort/);
        expect(() => defineListSpec({ sort: ['a'], filters: { page: 'eq' } })).toThrow(/convention/);
        expect(() => defineListSpec({ sort: ['a'], filters: { q: 'eq' } })).toThrow(/convention/);
        expect(() => defineListSpec({ sort: ['a'], filters: { x: 'weird' as any } })).toThrow(/unknown kind/);
        expect(Object.isFrozen(SPEC)).toBe(true);
    });
});

describe('parseListQuery', () => {
    it('without parameters: the default sort only', () => {
        expect(parseListQuery({}, SPEC)).toEqual({ sort: { column: 'created_date', order: 'desc' }, q: null, search: ['name', 'email'], joins: {}, conditions: [], warnings: [] });
        expect(parseListQuery(undefined, defineListSpec({ sort: ['a'] })).sort).toBeNull();
        expect(parseListQuery({ order: 'asc' }, SPEC).sort).toEqual({ column: 'created_date', order: 'asc' });
    });

    it('sort and order: a column of the list, asc or desc; anything else answers what is allowed', () => {
        expect(parseListQuery({ sort: 'name' }, SPEC).sort).toEqual({ column: 'name', order: 'asc' });
        expect(parseListQuery({ sort: ' name ', order: 'DESC' }, SPEC).sort).toEqual({ column: 'name', order: 'desc' });
        // What is not allowed is ignored (the default order stays) and named: the column is never used
        expect(ignored({ sort: 'password' })).toEqual(['unknown sort ignored']);
        expect(parseListQuery({ sort: 'password' }, SPEC).sort).toEqual({ column: 'created_date', order: 'desc' });
        expect(parseListQuery({ sort: 'password' }, defineListSpec({ sort: ['a'] })).sort).toBeNull();
        expect(ignored({ sort: 'name; DROP TABLE users' })).toEqual(['unknown sort ignored']);
        expect(ignored({ sort: 'name', order: 'sideways' })).toEqual(['invalid order ignored']);
        expect(parseListQuery({ sort: 'name', order: 'sideways' }, SPEC).sort).toEqual({ column: 'name', order: 'asc' });
        // An array or an object (?sort[]=x) is not a column
        expect(ignored({ sort: ['password'] })).toEqual(['unknown sort ignored']);
        // An object is not a column: it is ignored, like a missing sort\n        expect(parseListQuery({ sort: { $ne: 1 } }, SPEC).sort).toEqual({ column: 'created_date', order: 'desc' });
    });

    it('q needs a search, and has a limit', () => {
        expect(parseListQuery({ q: ' ana ' }, SPEC).q).toBe('ana');
        expect(parseListQuery({ q: '   ' }, SPEC).q).toBeNull();
        expect(ignored({ q: 'x'.repeat(201) })).toEqual(['q ignored: too long']);
        expect(parseListQuery({ q: 'x'.repeat(201) }, SPEC).q).toBeNull();
        expect(ignored({ q: 'ana' }, defineListSpec({ sort: ['a'] }))).toEqual(['q ignored: this list has no search']);
    });

    it('the filters: text, number, true / false and date ranges (a date alone as the end covers the day)', () => {
        const query = parseListQuery({ status: 'active', level: '70', active: 'TRUE', created_date_from: '2026-01-01', created_date_to: '2026-01-31' }, SPEC);
        expect(query.conditions).toEqual([
            { column: 'status', op: 'eq', value: 'active' }, { column: 'level', op: 'eq', value: 70 }, { column: 'active', op: 'eq', value: true },
            { column: 'created_date', op: 'gte', value: new Date('2026-01-01T00:00:00.000Z') },
            { column: 'created_date', op: 'lte', value: new Date('2026-01-31T23:59:59.999Z') },
        ]);
        expect(parseListQuery({ active: '0', created_date_to: '2026-01-31T10:00:00Z' }, SPEC).conditions)
            .toEqual([{ column: 'active', op: 'eq', value: false }, { column: 'created_date', op: 'lte', value: new Date('2026-01-31T10:00:00Z') }]);
        expect(ignored({ level: 'abc' })).toEqual(['invalid level ignored']);
        expect(ignored({ active: 'maybe' })).toEqual(['invalid active ignored']);
        expect(ignored({ created_date_from: 'yesterday' })).toEqual(['invalid created_date_from ignored']);
        expect(parseListQuery({ created_date_from: 'yesterday', status: 'ok' }, SPEC).conditions).toEqual([{ column: 'status', op: 'eq', value: 'ok' }]);
        expect(ignored({ status: 'x'.repeat(201) })).toEqual(['invalid status ignored']);
        // A filter that the list does not declare is ignored (as in 2.0)
        expect(parseListQuery({ password: 'x' }, SPEC).conditions).toEqual([]);
    });
});

describe('the checked query reaches the data without being pasted into a text', () => {
    const list = parseListQuery({ sort: 'name', order: 'desc', q: '50%_off\\', status: 'active', created_date_from: '2026-01-01', created_date_to: '2026-01-31' }, SPEC);

    it('likePattern: the wildcards of the client are not wildcards', () => {
        expect(likePattern('50%_off\\')).toBe('%50\\%\\_off\\\\%');
    });

    it('TypeORM: the order, the where with the search as alternatives, and the options of a route', () => {
        expect(listOrder(list)).toEqual({ name: 'DESC' });
        expect(listOrder(parseListQuery({}, defineListSpec({ sort: ['a'] })))).toBeUndefined();
        const where = listWhere({ is_deleted: 0 } as any, list) as any[];
        expect(where).toHaveLength(2);
        expect(where[0]).toEqual({ is_deleted: 0, status: 'active', created_date: Between(new Date('2026-01-01T00:00:00.000Z'), new Date('2026-01-31T23:59:59.999Z')), name: Like('%50\\%\\_off\\\\%') });
        expect(Object.keys(where[1])).toContain('email');
        // One end of a range
        const open = listWhere(undefined, parseListQuery({ created_date_from: '2026-01-01' }, SPEC)) as any;
        expect(open).toEqual({ created_date: MoreThanOrEqual(new Date('2026-01-01T00:00:00.000Z')) });
        expect((listWhere(undefined, parseListQuery({ created_date_to: '2026-01-01' }, SPEC)) as any).created_date).toEqual(LessThanOrEqual(new Date('2026-01-01T23:59:59.999Z')));
        // Alternatives of the route keep each one with the filters
        const alternatives = listWhere([{ a: 1 }, { b: 2 }] as any, parseListQuery({ status: 'x' }, SPEC)) as any[];
        expect(alternatives).toEqual([{ a: 1, status: 'x' }, { b: 2, status: 'x' }]);
        // Nothing asked: the where of the route stays as it was
        const route = { is_deleted: 0 } as any;
        expect(listWhere(route, parseListQuery({}, defineListSpec({ sort: ['a'] })))).toBe(route);
        expect(listWhere([], parseListQuery({ status: 'x' }, SPEC))).toEqual({ status: 'x' });
        const merged = withListQuery({ where: { is_deleted: 0 }, order: { id: 'DESC' }, take: 5 } as any, list);
        expect(merged.order).toEqual({ name: 'DESC' });
        expect(merged.take).toBe(5);
        // A route with its own order keeps it when the client chooses none
        expect(withListQuery({ order: { id: 'DESC' } } as any, parseListQuery({}, defineListSpec({ sort: ['a'] }))).order).toEqual({ id: 'DESC' });
        expect(withListQuery(null, parseListQuery({ status: 'x' }, SPEC)).where).toEqual({ status: 'x' });
    });

    it('a filter never takes the place of what the route allows over the same column: both conditions hold', () => {
        const asked = parseListQuery({ status: 'theirs' }, SPEC);
        expect(listWhere({ status: 'mine' } as any, asked)).toEqual({ status: And(Equal('mine'), Equal('theirs')) });
        expect(listWhere({ status: In(['a', 'b']) } as any, asked)).toEqual({ status: And(In(['a', 'b']), Equal('theirs')) });
        // In every alternative of the route, and with the search too
        expect(listWhere([{ status: 'mine' }, { level: 1 }] as any, asked)).toEqual([{ status: And(Equal('mine'), Equal('theirs')) }, { level: 1, status: 'theirs' }]);
        expect(listWhere({ name: 'Ana' } as any, parseListQuery({ q: 'b' }, SPEC))).toEqual([{ name: And(Equal('Ana'), Like('%b%')) }, { name: 'Ana', email: Like('%b%') }]);
        // The same value adds nothing; the conditions of a related entity are the ones of the route
        expect(listWhere({ status: 'mine' } as any, parseListQuery({ status: 'mine' }, SPEC))).toEqual({ status: 'mine' });
        expect(listWhere({ status: { id: 7 } } as any, asked)).toEqual({ status: { id: 7 } });
    });

    it('SQL: only "?" for the values and the names of the spec', () => {
        const sql = listSql(list, 'j');
        expect(sql.where).toBe(' AND j.`status` = ? AND j.`created_date` >= ? AND j.`created_date` <= ? AND (j.`name` LIKE ? OR j.`email` LIKE ?)');
        expect(sql.params).toHaveLength(5);
        expect(sql.params[0]).toBe('active');
        expect(sql.orderBy).toBe(' ORDER BY j.`name` DESC');
        const plain = listSql(parseListQuery({ active: 'true', sort: 'level' }, SPEC));
        expect(plain).toEqual({ where: ' AND `active` = ?', params: [1], orderBy: ' ORDER BY `level` ASC' });
        expect(() => listSql(list, 'bad alias')).toThrow();
    });

    it('a query builder: named parameters, a bracket for the search, and the order', () => {
        const calls: any[] = [];
        const builder: any = {
            andWhere: (...args: any[]) => { calls.push(['andWhere', ...args.map(arg => (typeof arg === 'string' ? arg : '<brackets>'))]); return builder; },
            setParameter: (...args: any[]) => { calls.push(['setParameter', ...args]); return builder; },
            orderBy: (...args: any[]) => { calls.push(['orderBy', ...args]); return builder; },
        };
        applyListQuery(builder, 'p', list);
        expect(calls[0]).toEqual(['andWhere', 'p.status = :listValue0', '<brackets>']);
        expect(calls.filter(call => call[0] === 'andWhere')).toHaveLength(4);
        expect(calls.find(call => call[0] === 'setParameter')).toEqual(['setParameter', 'listSearch', '%50\\%\\_off\\\\%']);
        expect(calls.find(call => call[0] === 'orderBy')).toEqual(['orderBy', 'p.name', 'DESC']);
        // Nothing asked and no sort: it adds nothing
        const empty: any[] = [];
        const quiet: any = { andWhere: () => empty.push(1), setParameter: () => empty.push(2), orderBy: () => empty.push(3) };
        applyListQuery(quiet, 'p', parseListQuery({}, defineListSpec({ sort: ['a'] })));
        expect(empty).toEqual([]);
        expect(() => applyListQuery(builder, 'p; x', list)).toThrow();
    });

    it('columns of another table: a declared join, "alias.column" names, one sort name for several columns', () => {
        const PEOPLE: ListSpec = defineListSpec({
            sort: ['id', 'name'],
            joins: { person: { table: 'users', from: 'user_id', skipDeleted: true } },
            sortBy: { name: ['person.first_name', 'person.last_name'] },
            search: ['person.first_name', 'person.email'],
        });
        const list = parseListQuery({ sort: 'name', order: 'desc', q: 'ana' }, PEOPLE);
        expect(list.sort).toEqual({ column: 'name', order: 'desc', columns: ['person.first_name', 'person.last_name'] });
        expect(list.joins.person.table).toBe('users');
        // A plain sort has no columns
        expect(parseListQuery({ sort: 'id' }, PEOPLE).sort).toEqual({ column: 'id', order: 'asc' });

        const calls: any[] = [];
        const builder: any = {
            expressionMap: { joinAttributes: [] as any[] },
            leftJoin: (...args: any[]) => { calls.push(['leftJoin', ...args]); builder.expressionMap.joinAttributes.push({ alias: { name: args[1] } }); return builder; },
            andWhere: (...args: any[]) => { calls.push(['andWhere', ...args.map(arg => (typeof arg === 'string' ? arg : '<brackets>'))]); return builder; },
            setParameter: () => builder,
            orderBy: (...args: any[]) => { calls.push(['orderBy', ...args]); return builder; },
            addOrderBy: (...args: any[]) => { calls.push(['addOrderBy', ...args]); return builder; },
        };
        applyListQuery(builder, 'm', list);
        // The join is made once, only with plain identifiers, and the deleted accounts count as no row
        expect(calls.filter(call => call[0] === 'leftJoin')).toEqual([['leftJoin', 'users', 'person', 'person.id = m.user_id AND person.is_deleted = 0']]);
        expect(calls.find(call => call[0] === 'orderBy')).toEqual(['orderBy', 'person.first_name', 'DESC']);
        expect(calls.find(call => call[0] === 'addOrderBy')).toEqual(['addOrderBy', 'person.last_name', 'DESC']);

        const sql = listSql(list, 'm');
        expect(sql.where).toBe(' AND (`person`.`first_name` LIKE ? OR `person`.`email` LIKE ?)');
        expect(sql.orderBy).toBe(' ORDER BY `person`.`first_name` DESC, `person`.`last_name` DESC');
    });

    it('a spec with joins is checked when it is declared', () => {
        const joins = { person: { table: 'users', from: 'user_id' } };
        expect(() => defineListSpec({ sort: ['a'], search: ['nobody.email'] })).toThrow(/join/);
        expect(() => defineListSpec({ sort: ['a'], joins, search: ['person.email; x'] })).toThrow(/identifier/i);
        expect(() => defineListSpec({ sort: ['a'], joins: { 'bad alias': joins.person } })).toThrow(/identifier/i);
        expect(() => defineListSpec({ sort: ['a'], joins: { person: { table: 'users; x', from: 'user_id' } } })).toThrow(/identifier/i);
        expect(() => defineListSpec({ sort: ['a'], joins, sortBy: { b: ['person.email'] } })).toThrow(/sortBy/);
        expect(() => defineListSpec({ sort: ['a'], joins, sortBy: { a: [] } })).toThrow(/at least one/);
        expect(() => defineListSpec({ sort: ['a'], joins, sortBy: { a: ['other.x'] } })).toThrow(/join/);
        expect(() => applyListQuery({ expressionMap: { joinAttributes: [] } } as any, 'm', { sort: null, q: 'a', search: ['x.y'], joins: {}, conditions: [], warnings: [] })).toThrow();
    });

    it('rows in memory: search, filters and sort, with dates and nulls', () => {
        const rows = [
            { name: 'Bea', email: 'b@example.com', level: 20, active: true, created_date: '2026-01-10T00:00:00Z' },
            { name: 'Ana', email: 'a@example.com', level: 70, active: false, created_date: '2026-02-10T00:00:00Z' },
            { name: null, email: 'c@example.com', level: 10, active: true, created_date: 'not a date' },
        ] as any[];
        expect(listRows(rows, parseListQuery({ sort: 'name' }, SPEC)).map(row => row.name)).toEqual(['Ana', 'Bea', null]);
        expect(listRows(rows, parseListQuery({ sort: 'name', order: 'desc' }, SPEC)).map(row => row.name)).toEqual(['Bea', 'Ana', null]);
        expect(listRows(rows, parseListQuery({ sort: 'level' }, SPEC)).map(row => row.level)).toEqual([10, 20, 70]);
        expect(listRows(rows, parseListQuery({ q: 'ANA' }, SPEC)).map(row => row.name)).toEqual(['Ana']);
        expect(listRows(rows, parseListQuery({ active: 'true' }, SPEC)).map(row => row.level).sort()).toEqual([10, 20]);
        expect(listRows(rows, parseListQuery({ level: '70' }, SPEC)).map(row => row.name)).toEqual(['Ana']);
        expect(listRows(rows, parseListQuery({ created_date_from: '2026-02-01' }, SPEC)).map(row => row.name)).toEqual(['Ana']);
        expect(listRows(rows, parseListQuery({ created_date_to: '2026-01-31' }, SPEC)).map(row => row.name)).toEqual(['Bea']);
        // Equal values keep their place; a missing value goes last either way
        expect(listRows([{ name: 'x', level: 1 }, { name: 'x', level: 2 }] as any[], parseListQuery({ sort: 'name' }, SPEC)).map(row => row.level)).toEqual([1, 2]);
    });

    it('sorts dates by their time, not by their text, and the same value by id', () => {
        // As text «Fri Dec 11» comes before «Wed Dec 09»: the newest coupon fell off the first page
        const rows = [
            { id: 1, name: 'wed', created_date: new Date('2026-12-09T10:00:00Z') },
            { id: 2, name: 'fri', created_date: new Date('2026-12-11T10:00:00Z') },
            { id: 3, name: 'fri too', created_date: new Date('2026-12-11T10:00:00Z') },
            { id: 4, name: 'thu', created_date: new Date('2026-12-10T10:00:00Z') },
        ];
        expect(listRows(rows, parseListQuery({ sort: 'created_date', order: 'desc' }, SPEC)).map(row => row.id)).toEqual([3, 2, 4, 1]);
        expect(listRows(rows, parseListQuery({ sort: 'created_date' }, SPEC)).map(row => row.id)).toEqual([1, 4, 2, 3]);
        expect(listRows([{ name: 'a' }, { name: null }] as any[], parseListQuery({ sort: 'name', order: 'desc' }, SPEC)).map(row => row.name)).toEqual(['a', null]);
        expect(listRows([{ name: null }, { name: 'a' }] as any[], parseListQuery({ sort: 'name' }, SPEC)).map(row => row.name)).toEqual(['a', null]);
    });

    it('a list in memory answers every row (as in 2.0) unless ?size= is sent; the pagination block always has the total', () => {
        const rows = Array.from({ length: 5 }, (_, index) => ({ name: `n${index}`, level: index }));
        const all = pageInMemory(rows, parseListQuery({}, SPEC), {}, 200);
        expect(all.rows).toHaveLength(5);
        expect(all.pagination).toEqual({ total: 5, page: 1, size: 5, total_pages: 1 });
        expect(pageInMemory([], parseListQuery({}, SPEC), {}, 200).pagination).toEqual({ total: 0, page: 1, size: 0, total_pages: 0 });
        const second = pageInMemory(rows, parseListQuery({ sort: 'level', order: 'desc' }, SPEC), { size: '2', page: '2' }, 200);
        expect(second.rows.map(row => row.level)).toEqual([2, 1]);
        expect(second.pagination).toEqual({ total: 5, page: 2, size: 2, total_pages: 3 });
        expect(pageInMemory(rows, parseListQuery({}, SPEC), { size: '999', page: 'x' }, 3).pagination).toEqual({ total: 5, page: 1, size: 3, total_pages: 2 });
        const viaRequest = memoryListOf({ query: { size: '1', sort: 'level' } } as any, rows, SPEC);
        expect(viaRequest.rows).toEqual([rows[0]]);
    });
});

describe('the answer and the document', () => {
    it('what the list does not allow is announced in a Warning header and in the debug log, and nothing is said when all is allowed', () => {
        const headers: Record<string, string[]> = {};
        const response = { setHeader: (name: string, value: string[]) => { headers[name] = value; } };
        announceListWarnings(response, parseListQuery({ sort: 'password', order: 'up' }, SPEC));
        expect(headers.Warning).toEqual(['299 - "invalid order ignored"', '299 - "unknown sort ignored"']);
        const quiet: Record<string, string[]> = {};
        announceListWarnings({ setHeader: (name: string, value: string[]) => { quiet[name] = value; } }, parseListQuery({ sort: 'name' }, SPEC));
        expect(quiet).toEqual({});
        // A response that cannot set headers (or none) is fine
        expect(() => announceListWarnings(undefined, parseListQuery({ sort: 'x' }, SPEC))).not.toThrow();
        expect(() => announceListWarnings({}, parseListQuery({ sort: 'x' }, SPEC))).not.toThrow();
    });

    it('the OpenAPI parameters of a list: sort, order, q and each filter', () => {
        const parameters = listQueryParameters(SPEC);
        expect(Object.keys(parameters)).toEqual(['sort', 'order', 'q', 'status', 'level', 'active', 'created_date_from', 'created_date_to']);
        expect(parameters.sort.enum).toEqual(['name', 'created_date', 'level']);
        expect(parameters.level.type).toBe('number');
        expect(parameters.active.type).toBe('boolean');
        expect(parameters.created_date_from.format).toBe('date-time');
        expect(Object.keys(listQueryParameters(defineListSpec({ sort: ['a'] })))).toEqual(['sort', 'order']);
    });
});
