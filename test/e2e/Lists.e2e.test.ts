import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Document } from '@TenshiJS/entity/Document';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    end to end: the convention of the lists (sort, order, q, filters, page, size, total) on the lists of the core: the
    users (generic get_all), the roles, the plans and the coupons (cut in memory), the audit and the jobs. A request that
    asks for a column or a value the list does not allow is ignored (as in 2.0) and named in a Warning header, and nothing the client sends is ever part of the SQL.
*/

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const NAMES = ['Carla', 'Ana', 'Bea'];

describeWithDb('e2e: the convention of the lists', () => {
    let app: Express;
    const api = () => request(app);
    let token = '';
    const as = () => ({ authorization: `Bearer ${token}`, 'x-api-key': apiKey });

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const name of NAMES) {
            await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(name.toLowerCase()), first_name: `${name}${run}`, last_name: 'Lista', password: await hashPassword(PASSWORD),
                role_code: name === 'Bea' ? config.ROLES.ADMIN_ROLE : 'CUSTOMER', account_status: 'active', is_active_from_email: true,
            }));
        }
        const login = await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD });
        token = login.body.data.access_token;
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.getRepository(Document).delete({ code: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
        await ds.query('DELETE FROM auth_tickets WHERE created_date >= ?', [startedAt]);
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('users: search, filter, sort, page and the total; a request without parameters answers as in 2.0', async () => {
        const plain = await api().get('/User/get_all').set(as());
        expect(plain.status).toBe(200);
        expect(plain.body.pagination.total).toBeGreaterThanOrEqual(3);

        const found = await api().get('/User/get_all').query({ q: run, sort: 'first_name', order: 'desc' }).set(as());
        expect(found.status).toBe(200);
        expect(found.body.data.map((user: any) => user.first_name)).toEqual(NAMES.map(name => `${name}${run}`).sort().reverse());
        expect(found.body.pagination).toEqual(expect.objectContaining({ total: 3, page: 1 }));

        const filtered = await api().get('/User/get_all').query({ q: run, role_code: 'CUSTOMER', sort: 'first_name' }).set(as());
        expect(filtered.body.data.map((user: any) => user.first_name)).toEqual([`Ana${run}`, `Carla${run}`]);
        expect(filtered.body.pagination.total).toBe(2);

        const paged = await api().get('/User/get_all').query({ q: run, sort: 'first_name', size: 2, page: 2 }).set(as());
        expect(paged.body.data.map((user: any) => user.first_name)).toEqual([`Carla${run}`]);
        expect(paged.body.pagination).toEqual(expect.objectContaining({ total: 3, page: 2, size: 2, total_pages: 2 }));

        const none = await api().get('/User/get_all').query({ q: run, created_date_from: '2999-01-01' }).set(as());
        expect(none.body.pagination.total).toBe(0);
        const today = new Date().toISOString().slice(0, 10);
        const day = await api().get('/User/get_all').query({ q: run, created_date_from: today, created_date_to: today }).set(as());
        expect(day.body.pagination.total).toBe(3);
        // The wildcards of the client are not wildcards
        expect((await api().get('/User/get_all').query({ q: '%' }).set(as())).body.pagination.total).toBe(0);
    });

    it('a filter only narrows what the person may see: asking for the rows of somebody else finds nothing', async () => {
        const ds = await Database.getInstance();
        const people = await ds.getRepository(User).findBy({ email: Like(`${run}-%`) });
        const idOf = (name: string) => String(people.find(user => user.email === emailOf(name))!.id);
        for (const name of ['ana', 'carla']) {
            await ds.getRepository(Document).save(Object.assign(new Document(), {
                title: `${name}${run}`, code: `${run}-${name}`, file_name: `${run}-${name}.pdf`, extension: 'pdf', type: 'DOC', id_for_table: 0, user_id: idOf(name),
            }));
        }
        const login = await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf('ana'), password: PASSWORD });
        const ana = { authorization: `Bearer ${login.body.data.access_token}`, 'x-api-key': apiKey };
        const titles = async (query: Record<string, string>) => {
            const answer = await api().get('/Document/get_all').query(query).set(ana);
            expect(answer.status).toBe(200);
            return [answer.body.data.length, answer.body.pagination.total, JSON.stringify(answer.body).includes(`carla${run}`)];
        };
        expect(await titles({})).toEqual([1, 1, false]);
        expect(await titles({ user_id: idOf('ana') })).toEqual([1, 1, false]);
        expect(await titles({ user_id: idOf('carla') })).toEqual([0, 0, false]);
        expect(await titles({ user_id: idOf('carla'), q: run })).toEqual([0, 0, false]);
    });

    it('what the list does not allow is ignored (the same rows as without it) and named in a Warning header', async () => {
        const plain = await api().get('/User/get_all').query({ q: run, sort: 'first_name' }).set(as());
        for (const query of [{ sort: 'password' }, { sort: 'id; DROP TABLE users' }, { sort: 'first_name', order: 'up' }, { created_date_from: 'yesterday' },
                             { is_active_from_email: 'maybe' }, { q: 'x'.repeat(300) }]) {
            const res = await api().get('/User/get_all').query(query).set(as());
            expect([JSON.stringify(query), res.status]).toEqual([JSON.stringify(query), 200]);
            expect(String(res.headers.warning)).toMatch(/^299 - "/);
        }
        const bad = await api().get('/User/get_all').query({ q: run, sort: 'password' }).set(as());
        expect(bad.headers.warning).toBe('299 - "unknown sort ignored"');
        expect(bad.body.pagination.total).toBe(plain.body.pagination.total);
        // Nothing is warned when all is allowed
        expect(plain.headers.warning).toBeUndefined();
        // A value that looks like SQL is only a value
        const injection = await api().get('/User/get_all').query({ role_code: "x' OR '1'='1", q: "' OR 1=1 --" }).set(as());
        expect(injection.status).toBe(200);
        expect(injection.body.pagination.total).toBe(0);
    });
    it('roles: the list in memory is sorted, searched and filtered, with the total', async () => {
        const all = await api().get('/roles').set(as());
        expect(all.status).toBe(200);
        expect(all.body.pagination.total).toBe(all.body.data.length);

        const sorted = await api().get('/roles').query({ sort: 'level', order: 'desc' }).set(as());
        expect(sorted.body.data[0].level).toBe(100);
        const levels = sorted.body.data.map((role: any) => role.level);
        expect(levels).toEqual([...levels].sort((a: number, b: number) => b - a));
        const clients = await api().get('/roles').query({ system_key: 'client' }).set(as());
        expect(clients.body.data.map((role: any) => role.system_key)).toEqual(['client']);
        expect((await api().get('/roles').query({ q: 'zzz-no-role' }).set(as())).body.pagination.total).toBe(0);
        const paged = await api().get('/roles').query({ sort: 'level', size: 1 }).set(as());
        expect(paged.body.data).toHaveLength(1);
        expect(paged.body.pagination.total).toBeGreaterThan(1);
        const unknown = await api().get('/roles').query({ sort: 'permissions' }).set(as());
        expect(unknown.status).toBe(200);
        expect(unknown.headers.warning).toContain('unknown sort');
    });

    it('plans and coupons: the catalogs answer the same convention', async () => {
        const plans = await api().get('/plan/get_all').query({ sort: 'code', order: 'desc' }).set(as());
        expect(plans.status).toBe(200);
        expect(plans.body.pagination.total).toBe(plans.body.data.length);
        expect((await api().get('/plan/get_all').query({ sort: 'prices' }).set(as())).headers.warning).toContain('unknown sort');
        const coupons = await api().get('/coupon/get_all').query({ q: `${run}-none`, sort: 'code' }).set(as());
        expect(coupons.status).toBe(200);
        expect(coupons.body.data).toEqual([]);
        expect(coupons.body.pagination.total).toBe(0);
        expect((await api().get('/coupon/get_all').query({ order: 'sideways' }).set(as())).headers.warning).toContain('invalid order');
    });

    it('the audit and the jobs: the generic list and the list with its own query', async () => {
        const audit = await api().get('/audit').query({ sort: 'id', order: 'asc', action: 'user.logged_in', is_security: 'true' }).set(as());
        expect(audit.status).toBe(200);
        const ids = audit.body.data.map((row: any) => row.id);
        expect(ids).toEqual([...ids].sort((a: number, b: number) => a - b));
        expect(audit.body.data.every((row: any) => row.action === 'user.logged_in')).toBe(true);
        expect((await api().get('/audit').query({ sort: 'changes' }).set(as())).headers.warning).toContain('unknown sort');

        const jobs = await api().get('/jobs').query({ sort: 'id', order: 'asc', status: 'succeeded', q: 'tenshi' }).set(as());
        expect(jobs.status).toBe(200);
        expect(jobs.body.pagination).toEqual(expect.objectContaining({ total: expect.any(Number) }));
        const ignoredSort = await api().get('/jobs').query({ sort: 'payload' }).set(as());
        expect(ignoredSort.status).toBe(200);
        expect(ignoredSort.headers.warning).toContain('unknown sort');
        expect((await api().get('/jobs').query({ status: 'bogus' }).set(as())).status).toBe(400);
    });

    it('the OpenAPI document shows the parameters of each list', async () => {
        // Open while the server debugs (otherwise it needs a token)
        const debugging = config.SERVER.IS_DEBUGGING;
        config.SERVER.IS_DEBUGGING = true;
        const document = JSON.parse((await api().get('/openapi.json')).text);
        config.SERVER.IS_DEBUGGING = debugging;
        const names = (path: string) => (document.paths[path].get.parameters ?? []).map((parameter: any) => parameter.name);
        expect(names('/User/get_all')).toEqual(expect.arrayContaining(['page', 'size', 'sort', 'order', 'q', 'role_code', 'created_date_from', 'created_date_to']));
        expect(names('/roles')).toEqual(expect.arrayContaining(['sort', 'order', 'q', 'system_key']));
        expect(names('/audit')).toEqual(expect.arrayContaining(['sort', 'q', 'action']));
        const sort = document.paths['/User/get_all'].get.parameters.find((parameter: any) => parameter.name === 'sort');
        expect(sort.schema.enum).toContain('email');
        expect(sort.schema.enum).not.toContain('password');
    });
});
