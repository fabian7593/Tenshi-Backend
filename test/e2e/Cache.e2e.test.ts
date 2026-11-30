import request from 'supertest';
import { Express, Router } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { cacheNamespace } from '@TenshiJS/cache/CacheFactory';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    The cache end to end: the admin of the cache (403 for a client, counters, emptying a namespace or a
    tag with an audit row), the UDC lists served from the cache and emptied by every change, and the
    ETag / Cache-Control rules (304, private for a JWT, public only for a request with no JWT and no
    API key). It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const clientEmail = `${run}-client@example.com`;
const PUBLIC_PATH = `/cache-test-${run}`;
const BROKEN_PATH = `/cache-broken-${run}`;

describeWithDb('e2e C: cache admin, UDC lists, ETag and Cache-Control', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    let counter = 0;

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        // A public route for the Cache-Control test: no JWT and no API key
        config.HTTP_REQUEST.REQUEST_WITHOUT_JWT.push(PUBLIC_PATH, BROKEN_PATH);
        config.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY.push(PUBLIC_PATH, BROKEN_PATH);
        const router = Router();
        router.get(PUBLIC_PATH, (_req, res) => { res.status(200).json({ answer: counter }); });
        router.get(BROKEN_PATH, (_req, res) => { res.status(500).json({ error: 'broken' }); });
        app = await createApp({ routes: [router] });
        const ds = await Database.getInstance();
        await ds.getRepository(User).save(Object.assign(new User(), {
            email: clientEmail, first_name: 'Ana', last_name: 'Ejemplo', password: await hashPassword(PASSWORD),
            role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
        }));
        const login = async (email: string, password: string) =>
            (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
        tokens.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        tokens.client = await login(clientEmail, PASSWORD);
    });

    afterAll(async () => {
        config.HTTP_REQUEST.REQUEST_WITHOUT_JWT.splice(-2, 2);
        config.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY.splice(-2, 2);
        config.CACHE.HTTP.RULES.length = 0;
        const ds = await Database.getInstance();
        await ds.query('DELETE FROM units_dynamic_central WHERE code LIKE ?', [`${run}-%`]);
        await ds.query('DELETE FROM tenshi_cache_versions WHERE name = ?', ['cache:udc']);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    const stats = async () => (await api().get('/cache/stats').set(as('admin'))).body.data;
    const namespaceStats = async (name: string) => (await stats()).namespaces.find((item: any) => item.namespace === name);

    it('the admin sees the counters of every namespace; a client and a visitor cannot', async () => {
        // Without a token the request is refused before it reaches the route
        expect((await api().get('/cache/stats').set('x-api-key', apiKey)).status).toBe(400);
        expect((await api().get('/cache/stats').set(as('client'))).status).toBe(403);
        const answer = await api().get('/cache/stats').set(as('admin'));
        expect(answer.status).toBe(200);
        expect(answer.body.data).toMatchObject({ driver: 'memory', prefix: config.CACHE.PREFIX });
        const names = answer.body.data.namespaces.map((item: any) => item.namespace);
        // The namespaces of the modules that are on are there before their first use
        expect(names).toEqual(expect.arrayContaining(['udc', 'permissions']));
        expect(answer.body.data.namespaces[0]).toEqual(expect.objectContaining({
            driver: 'memory', hits: expect.any(Number), misses: expect.any(Number), hit_rate: expect.any(Number), errors: 0,
        }));
        // The permissions are read from the cache on every request
        expect((await namespaceStats('permissions')).hits).toBeGreaterThan(0);
    });

    it('the lists of the UDC are served from the cache, and every change shows at once', async () => {
        const code = `${run}-red`;
        const added = await api().post('/udc/add').set(as('admin')).send({ code, name: 'Red', value1: '#f00' });
        expect(added.status).toBe(200);
        const list = () => api().get('/udc/get_all').query({ code }).set(as('admin'));

        const first = await list();
        expect(first.body.data.map((row: any) => row.name)).toEqual(['Red']);
        const before = await namespaceStats('udc');
        const second = await list();
        expect(second.body.data).toEqual(first.body.data);
        expect(second.body.pagination).toEqual(first.body.pagination);
        const after = await namespaceStats('udc');
        // The rows and their count were both in the cache
        expect(after.hits - before.hits).toBe(2);
        expect(after.loads).toBe(before.loads);

        const id = added.body.data.id;
        expect((await api().put('/udc/edit').query({ id }).set(as('admin')).send({ name: 'Crimson', value1: '#f00' })).status).toBe(200);
        expect((await list()).body.data.map((row: any) => row.name)).toEqual(['Crimson']);

        expect((await api().delete('/udc/delete').query({ id }).set(as('admin'))).status).toBe(200);
        expect((await list()).body.data).toEqual([]);

        // Added in bulk: also visible at once
        const bulk = await api().post('/udc/add_multiple').set(as('admin')).send([
            { code: `${run}-b1`, name: 'B1', value1: '1' }, { code: `${run}-b2`, name: 'B2', value1: '2' },
        ]);
        expect(bulk.status).toBe(200);
        expect((await api().get('/udc/get_all').query({ code: `${run}-b2` }).set(as('admin'))).body.data).toHaveLength(1);
    });

    it('the admin empties a namespace or one tag of it, and it is audited; wrong requests are refused', async () => {
        // A namespace of its own, without a stamp: the UDC writes of the test above move the stamp of
        // the real 'udc' namespace, and a stamp check between two lines here would empty it
        const probe = `cache-probe-${run}`;
        const udc = cacheNamespace(probe);
        await udc.set('probe', 1, { tags: ['probe-tag'] });
        await udc.set('probe-2', 2, { tags: ['other-tag'] });

        expect((await api().delete(`/cache/namespaces/${probe}/tags/probe-tag`).set(as('client'))).status).toBe(403);
        const tag = await api().delete(`/cache/namespaces/${probe}/tags/probe-tag`).set(as('admin'));
        expect(tag.status).toBe(200);
        expect(tag.body.data).toEqual({ namespace: probe, tag: 'probe-tag', removed: 1 });
        expect(await udc.get('probe')).toBeUndefined();
        expect(await udc.get('probe-2')).toBe(2);

        const cleared = await api().delete(`/cache/namespaces/${probe}`).set(as('admin'));
        expect(cleared.status).toBe(200);
        expect(cleared.body.data).toEqual({ namespace: probe, tag: null, removed: null });
        expect(await udc.get('probe-2')).toBeUndefined();

        expect((await api().delete('/cache/namespaces/nothing-here').set(as('admin'))).status).toBe(404);
        expect((await api().delete(`/cache/namespaces/${probe}/tags/bad%20tag`).set(as('admin'))).status).toBe(400);

        const rows = await (await Database.getInstance()).getRepository(AuditLog).find({ where: { created_date: MoreThanOrEqual(startedAt), action: 'cache.cleared' } });
        expect(rows).toHaveLength(2);
        expect(rows.map(row => row.entity_id)).toEqual([probe, probe]);
        expect(rows.map(row => JSON.parse(row.changes as string)).map(change => change.tag).sort()).toEqual([null, 'probe-tag']);
    });

    describe('ETag and Cache-Control by route (CACHE.HTTP.RULES, no restart)', () => {
        afterEach(() => { config.CACHE.HTTP.RULES.length = 0; });
        const rule = (path: string, extra: Record<string, unknown> = {}) =>
            config.CACHE.HTTP.RULES.push({ PATH: path, METHODS: ['GET', 'HEAD'], MAX_AGE_SECONDS: 30, SCOPE: 'public', ETAG: true, ...extra } as any);

        it('without a rule nothing is added (not even the implicit ETag of Express)', async () => {
            const answer = await api().get(PUBLIC_PATH);
            expect(answer.status).toBe(200);
            expect(answer.headers.etag).toBeUndefined();
            expect(answer.headers['cache-control']).toBeUndefined();
        });

        it('a request without JWT or API key gets a public answer with an ETag, and 304 when nothing changed', async () => {
            rule(PUBLIC_PATH);
            const first = await api().get(PUBLIC_PATH);
            expect(first.status).toBe(200);
            expect(first.headers['cache-control']).toBe('public, max-age=30');
            expect(first.headers.vary).toMatch(/authorization/i);
            const etag = first.headers.etag;
            expect(etag).toMatch(/^W\//);

            const again = await api().get(PUBLIC_PATH).set('If-None-Match', etag);
            expect(again.status).toBe(304);
            expect(again.text).toBe('');
            expect(again.headers.etag).toBe(etag);
            expect(again.headers['cache-control']).toBe('public, max-age=30');

            // The answer changed: the old tag no longer matches
            counter++;
            const changed = await api().get(PUBLIC_PATH).set('If-None-Match', etag);
            expect(changed.status).toBe(200);
            expect(changed.body).toEqual({ answer: 1 });
            expect(changed.headers.etag).not.toBe(etag);
        });

        it('a request with a JWT or an API key is never answered as public, whatever the rule says', async () => {
            rule(PUBLIC_PATH);
            expect((await api().get(PUBLIC_PATH).set('Authorization', `Bearer ${tokens.admin}`)).headers['cache-control']).toBe('private, max-age=30');
            expect((await api().get(PUBLIC_PATH).set('x-api-key', apiKey)).headers['cache-control']).toBe('private, max-age=30');

            rule('/udc/*', { MAX_AGE_SECONDS: 0 });
            const list = await api().get('/udc/get_all').set(as('admin'));
            expect(list.headers['cache-control']).toBe('private, no-cache');
            const revalidated = await api().get('/udc/get_all').set(as('admin')).set('If-None-Match', list.headers.etag);
            expect(revalidated.status).toBe(304);
        });

        it('a rule can leave the ETag out, an error is never kept, and a POST is not touched', async () => {
            rule(PUBLIC_PATH, { ETAG: false });
            const answer = await api().get(PUBLIC_PATH);
            expect(answer.headers.etag).toBeUndefined();
            expect(answer.headers['cache-control']).toBe('public, max-age=30');

            rule(BROKEN_PATH);
            const broken = await api().get(BROKEN_PATH);
            expect(broken.status).toBe(500);
            expect(broken.headers['cache-control']).toBe('no-store');

            rule('/udc/*', { METHODS: ['GET', 'HEAD', 'POST'] });
            const posted = await api().post('/udc/add').set(as('admin')).send({ code: `${run}-post`, name: 'Post', value1: '1' });
            expect(posted.status).toBe(200);
            expect(posted.headers['cache-control']).toBeUndefined();
        });
    });
});
