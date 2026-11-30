import ConfigManager from '@TenshiJS/config/ConfigManager';
import {
    cacheControlOf, etagMatches, etagOf, findHttpCacheRule, httpCache, httpCacheRules, rulePathMatches,
} from '@TenshiJS/middlewares/HttpCacheMiddleware';

/*
    ETag and Cache-Control with a request and a response made by hand: the rules of the
    paths, the weak ETag, the 304 and the promise that a personal answer is never public. The same
    middleware on the real application is in test/e2e/Cache.e2e.test.ts.
*/

function fakeRequest(overrides: Record<string, unknown> = {}): any {
    return { method: 'GET', path: '/things', headers: {}, ...overrides };
}

function fakeResponse(status: number = 200, locals: Record<string, unknown> = {}): any {
    const res: any = {
        statusCode: status, locals, headers: {} as Record<string, string>,
        setHeader: (name: string, value: string) => { res.headers[name] = value; },
        vary: (fields: string) => { res.headers.Vary = fields; },
        status: (code: number) => { res.statusCode = code; return res; },
        send: jest.fn((body?: unknown) => body),
    };
    return res;
}

/** Runs the middleware, then sends [body] like a route would. */
function answer(options: Parameters<typeof httpCache>[0], req: any, res: any, body: unknown = '{"data":1}') {
    const next = jest.fn();
    httpCache(options)(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    return res.send(body);
}

describe('the pieces', () => {
    it('the ETag is weak and the same for the same body', () => {
        expect(etagOf('{"a":1}')).toMatch(/^W\/"[A-Za-z0-9_-]+"$/);
        expect(etagOf('{"a":1}')).toBe(etagOf(Buffer.from('{"a":1}')));
        expect(etagOf('{"a":1}')).not.toBe(etagOf('{"a":2}'));
    });

    it('If-None-Match matches by weak comparison, in a list, or with *', () => {
        const etag = etagOf('x');
        expect(etagMatches(undefined, etag)).toBe(false);
        expect(etagMatches(etag, etag)).toBe(true);
        expect(etagMatches(etag.replace('W/', ''), etag)).toBe(true);
        expect(etagMatches(`"other", ${etag}`, etag)).toBe(true);
        expect(etagMatches('"other"', etag)).toBe(false);
        expect(etagMatches('*', etag)).toBe(true);
    });

    it('Cache-Control: public only for a public rule and a request that is not personal', () => {
        expect(cacheControlOf({ maxAgeSeconds: 60, scope: 'public' }, false)).toBe('public, max-age=60');
        expect(cacheControlOf({ maxAgeSeconds: 60, scope: 'public' }, true)).toBe('private, max-age=60');
        expect(cacheControlOf({ maxAgeSeconds: 60 }, false)).toBe('private, max-age=60');
        expect(cacheControlOf({ maxAgeSeconds: 60, scope: 'private' }, false)).toBe('private, max-age=60');
        expect(cacheControlOf({ maxAgeSeconds: 0, scope: 'public' }, false)).toBe('public, no-cache');
        expect(cacheControlOf({ maxAgeSeconds: -5 }, false)).toBe('private, no-cache');
        expect(cacheControlOf({ maxAgeSeconds: 'x' as any, scope: 'public' }, false)).toBe('public, no-cache');
        expect(cacheControlOf({ maxAgeSeconds: 12.9 }, false)).toBe('private, max-age=12');
    });

    it('a rule path is exact or a prefix ending in /*, ignoring a final slash', () => {
        expect(rulePathMatches('/plans', '/plans')).toBe(true);
        expect(rulePathMatches('/plans', '/plans/')).toBe(true);
        expect(rulePathMatches('/plans/', '/plans')).toBe(true);
        expect(rulePathMatches('/plans', '/plans/pro')).toBe(false);
        expect(rulePathMatches('/', '/')).toBe(true);
        expect(rulePathMatches('/udc/*', '/udc')).toBe(true);
        expect(rulePathMatches('/udc/*', '/udc/get_all')).toBe(true);
        expect(rulePathMatches('/udc/*', '/udcs')).toBe(false);
    });

    it('finds the first rule of the method and the path', () => {
        const rules = [
            { PATH: '/a', METHODS: ['POST'], MAX_AGE_SECONDS: 1, SCOPE: 'private' as const, ETAG: true },
            { PATH: '/a', METHODS: ['GET', 'HEAD'], MAX_AGE_SECONDS: 2, SCOPE: 'private' as const, ETAG: true },
        ];
        expect(findHttpCacheRule('get', '/a', rules)?.MAX_AGE_SECONDS).toBe(2);
        expect(findHttpCacheRule('POST', '/a', rules)?.MAX_AGE_SECONDS).toBe(1);
        expect(findHttpCacheRule('GET', '/b', rules)).toBeUndefined();
        expect(findHttpCacheRule('DELETE', '/a', rules)).toBeUndefined();
    });
});

describe('httpCache', () => {
    it('sets ETag and Cache-Control on a 2xx answer', () => {
        const res = fakeResponse();
        answer({ maxAgeSeconds: 30, scope: 'public' }, fakeRequest(), res);
        expect(res.headers['Cache-Control']).toBe('public, max-age=30');
        expect(res.headers.ETag).toBe(etagOf('{"data":1}'));
        expect(res.headers.Vary).toMatch(/authorization/i);
        expect(res.statusCode).toBe(200);
    });

    it('answers 304 when If-None-Match has the ETag of the answer, and 200 when it does not', () => {
        const etag = etagOf('{"data":1}');
        const same = fakeResponse();
        answer({ maxAgeSeconds: 0 }, fakeRequest({ headers: { 'if-none-match': etag } }), same);
        expect(same.statusCode).toBe(304);
        expect(same.headers.ETag).toBe(etag);
        expect(same.headers['Cache-Control']).toBe('private, no-cache');

        const other = fakeResponse();
        answer({ maxAgeSeconds: 0 }, fakeRequest({ headers: { 'if-none-match': '"stale"' } }), other);
        expect(other.statusCode).toBe(200);
    });

    it('a request with a JWT, an API key or a user known to the server is never answered as public', () => {
        for (const personal of [
            fakeRequest({ headers: { authorization: 'Bearer x' } }),
            fakeRequest({ headers: { 'x-api-key': 'k' } }),
        ]) {
            const res = fakeResponse();
            answer({ maxAgeSeconds: 60, scope: 'public' }, personal, res);
            expect(res.headers['Cache-Control']).toBe('private, max-age=60');
        }
        const known = fakeResponse(200, { jwtData: { id: 7 } });
        answer({ maxAgeSeconds: 60, scope: 'public' }, fakeRequest(), known);
        expect(known.headers['Cache-Control']).toBe('private, max-age=60');
    });

    it('a private rule has no Vary and can leave the ETag out', () => {
        const res = fakeResponse();
        answer({ maxAgeSeconds: 5, scope: 'private', etag: false }, fakeRequest({ headers: { 'if-none-match': '*' } }), res);
        expect(res.headers.Vary).toBeUndefined();
        expect(res.headers.ETag).toBeUndefined();
        expect(res.statusCode).toBe(200);
    });

    it('an error answer is never kept; a body that is not text is left alone', () => {
        const failed = fakeResponse(500);
        answer({ maxAgeSeconds: 60, scope: 'public' }, fakeRequest(), failed);
        expect(failed.headers['Cache-Control']).toBe('no-store');
        expect(failed.headers.ETag).toBeUndefined();

        const redirect = fakeResponse(302);
        answer({ maxAgeSeconds: 60 }, fakeRequest(), redirect);
        expect(redirect.headers['Cache-Control']).toBeUndefined();

        const object = fakeResponse();
        answer({ maxAgeSeconds: 60 }, fakeRequest(), object, { not: 'text' });
        expect(object.headers['Cache-Control']).toBeUndefined();

        const buffer = fakeResponse();
        answer({ maxAgeSeconds: 60 }, fakeRequest(), buffer, Buffer.from('bytes'));
        expect(buffer.headers.ETag).toBe(etagOf(Buffer.from('bytes')));
    });

    it('only reads are kept: a POST goes through untouched', () => {
        const res = fakeResponse();
        const original = res.send;
        const next = jest.fn();
        httpCache({ maxAgeSeconds: 60 })(fakeRequest({ method: 'POST' }), res, next);
        expect(next).toHaveBeenCalled();
        expect(res.send).toBe(original);
        res.send('{}');
        expect(res.headers['Cache-Control']).toBeUndefined();
    });

    it('decides once: a second send goes straight to Express', () => {
        const res = fakeResponse();
        const original = res.send;
        answer({ maxAgeSeconds: 60 }, fakeRequest(), res);
        expect(original).toHaveBeenCalledTimes(1);
        res.send('again');
        expect(original).toHaveBeenCalledTimes(2);
    });
});

describe('httpCacheRules (CACHE.HTTP.RULES, read on every request)', () => {
    const rules = () => ConfigManager.getInstance().getConfig().CACHE.HTTP.RULES;
    afterEach(() => { rules().length = 0; });

    it('does nothing without a rule', () => {
        const res = fakeResponse();
        const original = res.send;
        const next = jest.fn();
        httpCacheRules()(fakeRequest(), res, next);
        expect(next).toHaveBeenCalledTimes(1);
        expect(res.send).toBe(original);
    });

    it('applies the rule that fits, with no restart', () => {
        rules().push({ PATH: '/things', METHODS: ['GET'], MAX_AGE_SECONDS: 45, SCOPE: 'public', ETAG: true });
        const res = fakeResponse();
        const next = jest.fn();
        httpCacheRules()(fakeRequest(), res, next);
        expect(next).toHaveBeenCalledTimes(1);
        res.send('{"a":1}');
        expect(res.headers['Cache-Control']).toBe('public, max-age=45');

        const other = fakeResponse();
        httpCacheRules()(fakeRequest({ path: '/elsewhere' }), other, jest.fn());
        other.send('{}');
        expect(other.headers['Cache-Control']).toBeUndefined();
    });
});
