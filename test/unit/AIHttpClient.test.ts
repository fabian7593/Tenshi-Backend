import { AIHttpClient, FetchLike, parseRetryAfter, providerMessage } from '@TenshiJS/ai/http/AIHttpClient';
import { ConcurrencyLimiter, resetSharedLimiters, sharedLimiter } from '@TenshiJS/ai/http/ConcurrencyLimiter';
import { readLines, sseData } from '@TenshiJS/ai/http/streamLines';
import { AIError } from '@TenshiJS/ai/AIErrors';

const KEY = 'test-key-not-real-123456';

/** A fetch double answering [responses] in order (a function answer can inspect the call). */
function scriptedFetch(responses: Array<any>) {
    const calls: Array<{ url: string; init: any }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
        calls.push({ url, init });
        const next = responses.shift();
        if (typeof next === 'function') return next(url, init);
        if (next instanceof Error) throw next;
        return next;
    };
    return { calls, fetchImpl };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => ({
    ok: status >= 200 && status < 300, status,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

function client(fetchImpl: FetchLike, overrides: Partial<ConstructorParameters<typeof AIHttpClient>[0]> = {}) {
    const sleeps: number[] = [];
    const http = new AIHttpClient({
        provider: 'testai', baseUrl: 'https://api.example.com/v1/', timeoutMs: 1000, maxRetries: 2, retryBaseDelayMs: 100,
        maxConcurrency: 4, secrets: [KEY], fetchImpl, sleep: async (ms) => { sleeps.push(ms); }, ...overrides,
    });
    return { http, sleeps };
}

beforeEach(() => resetSharedLimiters());

describe('AI HTTP client: timeouts, retries, errors', () => {
    it('posts JSON and joins the base URL and the path', async () => {
        const { calls, fetchImpl } = scriptedFetch([json(200, { ok: true })]);
        const { http } = client(fetchImpl);
        expect(await http.postJson('/chat/completions', { a: 1 }, { Authorization: `Bearer ${KEY}` })).toEqual({ ok: true });
        expect(calls[0].url).toBe('https://api.example.com/v1/chat/completions');
        expect(calls[0].init.method).toBe('POST');
        expect(calls[0].init.headers['Content-Type']).toBe('application/json');
        expect(JSON.parse(calls[0].init.body)).toEqual({ a: 1 });
        expect(await client(scriptedFetch([json(200, { models: [] })]).fetchImpl).http.getJson('api/tags')).toEqual({ models: [] });
    });

    it('retries 429 and 5xx with exponential backoff, and respects Retry-After', async () => {
        const { calls, fetchImpl } = scriptedFetch([json(503, { error: 'busy' }), json(429, { error: 'slow down' }, { 'retry-after': '2' }), json(200, { done: 1 })]);
        const { http, sleeps } = client(fetchImpl);
        expect(await http.postJson('x', {})).toEqual({ done: 1 });
        expect(calls).toHaveLength(3);
        expect(sleeps[0]).toBeGreaterThanOrEqual(100);
        expect(sleeps[0]).toBeLessThan(150);
        expect(sleeps[1]).toBe(2000);
    });

    it('gives up after MAX_RETRIES with a typed error', async () => {
        const { calls, fetchImpl } = scriptedFetch([json(500, 'a'), json(502, 'b'), json(504, 'c')]);
        const failure = await client(fetchImpl).http.postJson('x', {}).catch(e => e);
        expect(calls).toHaveLength(3);
        expect(failure).toBeInstanceOf(AIError);
        expect(failure.code).toBe('server_error');
        expect(failure.status).toBe(504);
        expect(failure.retryable).toBe(true);
    });

    it('never retries a 4xx, and maps 401/404/400 to clear codes', async () => {
        const unauthorized = scriptedFetch([json(401, { error: { message: `bad key ${KEY}` } })]);
        const error401 = await client(unauthorized.fetchImpl).http.postJson('x', {}).catch(e => e);
        expect(unauthorized.calls).toHaveLength(1);
        expect(error401.code).toBe('unauthorized');
        expect(error401.message).toContain('AI.PROVIDERS.TESTAI.API_KEY');
        // The key never appears, not even in the detail of the provider
        expect(error401.detail).toBe('bad key ***');
        expect(JSON.stringify(error401)).not.toContain(KEY);

        const missing = await client(scriptedFetch([json(404, { error: 'model "x" not found' })]).fetchImpl).http.postJson('x', {}).catch(e => e);
        expect(missing.code).toBe('bad_request');
        expect(missing.message).toContain('model name');
        expect(missing.detail).toBe('model "x" not found');

        const bad = await client(scriptedFetch([json(400, { message: 'context too long' })]).fetchImpl).http.postJson('x', {}).catch(e => e);
        expect(bad.code).toBe('bad_request');
        expect(bad.retryable).toBe(false);
    });

    it('turns a refused connection into "unavailable" with the hint, without the path', async () => {
        const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
        const { calls, fetchImpl } = scriptedFetch([refused]);
        const { http } = client(fetchImpl, { baseUrl: 'http://127.0.0.1:11434/secret/path', unreachableHint: 'Is it running?' });
        const failure = await http.postJson('api/chat', {}).catch(e => e);
        expect(calls).toHaveLength(1);
        expect(failure.code).toBe('unavailable');
        expect(failure.message).toBe('The AI provider "testai" cannot be reached at http://127.0.0.1:11434 (ECONNREFUSED). Is it running?');
    });

    it('retries a dropped connection, but not a timeout', async () => {
        const reset = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
        const dropped = scriptedFetch([reset, json(200, { ok: 1 })]);
        expect(await client(dropped.fetchImpl).http.postJson('x', {})).toEqual({ ok: 1 });

        const never: FetchLike = (_url, init) => new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
        let attempts = 0;
        const counting: FetchLike = (url, init) => { attempts++; return never(url, init); };
        const failure = await client(counting, { timeoutMs: 20 }).http.postJson('x', {}).catch(e => e);
        expect(failure.code).toBe('timeout');
        expect(failure.message).toContain('20 ms');
        expect(attempts).toBe(1);
    });

    it('reports a non-JSON answer as invalid_response', async () => {
        const failure = await client(scriptedFetch([json(200, '<html>proxy error</html>')]).fetchImpl).http.postJson('x', {}).catch(e => e);
        expect(failure.code).toBe('invalid_response');
    });

    it('streams lines and never retries once a line was delivered', async () => {
        async function* body() { yield 'data: {"a":1}\n\nda'; yield 'ta: {"a":2}\n'; yield new TextEncoder().encode('data: [DONE]'); }
        const lines: string[] = [];
        const ok = scriptedFetch([{ ok: true, status: 200, text: async () => '', body: body() }]);
        await client(ok.fetchImpl).http.postStream('x', {}, {}, line => lines.push(line));
        expect(lines.map(sseData).filter(Boolean)).toEqual(['{"a":1}', '{"a":2}', '[DONE]']);

        async function* broken() { yield 'data: {"a":1}\n'; throw Object.assign(new TypeError('terminated'), { cause: { code: 'ECONNRESET' } }); }
        const half = scriptedFetch([{ ok: true, status: 200, text: async () => '', body: broken() }, json(200, {})]);
        const failure = await client(half.fetchImpl).http.postStream('x', {}, {}, () => undefined).catch(e => e);
        expect(failure.code).toBe('unavailable');
        expect(failure.retryable).toBe(false);
        expect(half.calls).toHaveLength(1);
    });

    it('reads Retry-After and provider messages', () => {
        expect(parseRetryAfter('3')).toBe(3000);
        expect(parseRetryAfter(null)).toBeNull();
        expect(parseRetryAfter('not a date')).toBeNull();
        expect(parseRetryAfter(new Date(10_000).toUTCString(), 4_000)).toBe(6000);
        expect(providerMessage('{"error":{"message":"m1"}}')).toBe('m1');
        expect(providerMessage('{"error":"m2"}')).toBe('m2');
        expect(providerMessage('plain')).toBe('plain');
        expect(providerMessage('{"other":1}')).toBe('{"other":1}');
    });

    it('caps the backoff at 30 s', () => {
        const { http } = client(scriptedFetch([]).fetchImpl, { retryBaseDelayMs: 20_000 });
        expect(http.retryDelay(3)).toBe(30_000);
        expect(http.retryDelay(0, 60_000)).toBe(30_000);
    });
});

describe('concurrency limit per provider', () => {
    it('runs at most N tasks at once, the others wait in order', async () => {
        const limiter = new ConcurrencyLimiter(2);
        const order: string[] = [];
        const gates: Array<() => void> = [];
        const task = (name: string) => limiter.run(() => new Promise<void>(resolve => {
            order.push(`start ${name}`);
            gates.push(() => { order.push(`end ${name}`); resolve(); });
        }));
        const all = Promise.all([task('a'), task('b'), task('c')]);
        await new Promise(resolve => setImmediate(resolve));
        expect(limiter.running).toBe(2);
        expect(limiter.queued).toBe(1);
        gates.shift()!();
        await new Promise(resolve => setImmediate(resolve));
        expect(order).toEqual(['start a', 'start b', 'end a', 'start c']);
        gates.forEach(open => open());
        gates.length = 0;
        await new Promise(resolve => setImmediate(resolve));
        gates.forEach(open => open());
        await all;
        expect(limiter.running).toBe(0);
        expect(() => new ConcurrencyLimiter(0)).toThrow('positive integer');
    });

    it('shares one limiter per provider address', () => {
        expect(sharedLimiter('ollama|http://x', 2)).toBe(sharedLimiter('ollama|http://x', 2));
        expect(sharedLimiter('ollama|http://x', 2)).not.toBe(sharedLimiter('openai|http://y', 2));
    });

    it('reads lines from a web ReadableStream too', async () => {
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new TextEncoder().encode('{"a":1}\r\n{"b"'));
                controller.enqueue(new TextEncoder().encode(':2}\n'));
                controller.close();
            },
        });
        const lines: string[] = [];
        for await (const line of readLines(stream)) lines.push(line);
        expect(lines).toEqual(['{"a":1}', '{"b":2}']);
        expect(sseData('event: x')).toBeNull();
    });
});
