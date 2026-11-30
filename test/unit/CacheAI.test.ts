import { AIClient } from '@TenshiJS/ai/AIClient';
import { AIConfigError } from '@TenshiJS/ai/AIErrors';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { MemoryUsageRecorder } from '@TenshiJS/ai/usage/UsageRecorder';
import { useCreditMeter } from '@TenshiJS/ai/usage/CreditMeter';
import { aiCacheKey, AICacheOptions } from '@TenshiJS/ai/AICache';
import { JsonSchema } from '@TenshiJS/ai/json/JsonSchema';
import { AIChatRequest } from '@TenshiJS/ai/AITypes';
import { cacheNamespace, resetCacheForTests } from '@TenshiJS/cache/CacheFactory';
import { runWithTenant } from '@TenshiJS/tenancy/TenantContext';

/*
    The cache of the AI answers: opt-in by call, the same question gives the same answer
    without calling the model, and the answer is only for who asked (user and organization).
    The stamps of the database are not needed here (one process).
*/
jest.mock('tenshi/cache/VersionStamps', () => ({
    refreshStamps: async () => undefined,
    stampOf: () => 0,
    stampsAgeMs: () => 0,
    bumpStamp: async () => undefined,
}));

const CACHE: AICacheOptions = { ttlSeconds: 600, promptVersion: 'faq-v1' };
const question: AIChatRequest = { messages: [{ role: 'user', content: 'What is Tenshi?' }] };

function setup(replies: string[] = ['one', 'two', 'three']) {
    const fake = new FakeProvider({ replies });
    const recorder = new MemoryUsageRecorder();
    const client = new AIClient(fake, { profile: 'default', recorder });
    return { fake, recorder, client };
}

beforeEach(() => {
    resetCacheForTests();
    useCreditMeter(null);
});

afterAll(() => useCreditMeter(null));

describe('AI answers in the cache', () => {
    it('a call without cache in its context never touches the cache', async () => {
        const { fake, client } = setup();
        const context = { purpose: 'test', userId: 'u1' };
        expect((await client.chat(question, context)).text).toBe('one');
        expect((await client.chat(question, context)).text).toBe('two');
        expect(fake.requests).toHaveLength(2);
        expect(cacheNamespace('ai').stats().sets).toBe(0);
    });

    it('the same question is answered once: the second answer costs no call, no tokens, no usage row', async () => {
        const { fake, recorder, client } = setup();
        const context = { purpose: 'faq', userId: 'u1', cache: CACHE };
        const first = await client.chat(question, context);
        const second = await client.chat(question, context);
        expect(first.text).toBe('one');
        expect(first.cached).toBeUndefined();
        expect(second.text).toBe('one');
        expect(second.cached).toBe(true);
        expect(second.usage).toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
        expect(second.latencyMs).toBe(0);
        expect(fake.requests).toHaveLength(1);
        expect(recorder.entries).toHaveLength(1);
        expect(cacheNamespace('ai').stats()).toMatchObject({ hits: 1, misses: 1, loads: 1, sets: 1 });
    });

    it('a cached answer holds no credits and charges none', async () => {
        const reserve = jest.fn(async () => ({ settle: jest.fn(async () => undefined), release: jest.fn(async () => undefined) }));
        useCreditMeter({ reserve });
        const { client } = setup();
        const context = { purpose: 'faq', userId: 'u1', cache: CACHE };
        await client.chat(question, context);
        await client.chat(question, context);
        await client.chat(question, context);
        expect(reserve).toHaveBeenCalledTimes(1);
    });

    it('is for who asked: another user, another organization, another prompt version or another request get their own', async () => {
        const { fake, client } = setup(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
        const ask = (extra: Record<string, unknown>, request = question) => client.chat(request, { purpose: 'faq', userId: 'u1', cache: CACHE, ...extra });

        expect((await ask({})).text).toBe('a');
        expect((await ask({ userId: 'u2' })).text).toBe('b');
        expect((await ask({ cache: { ...CACHE, promptVersion: 'faq-v2' } })).text).toBe('c');
        expect((await ask({}, { ...question, temperature: 0.9 })).text).toBe('d');
        expect((await ask({}, { ...question, model: 'other-model' })).text).toBe('e');
        // Organization A and B: the same user and question, one call each
        expect((await runWithTenant('org-a', () => ask({}))).text).toBe('f');
        expect((await runWithTenant('org-b', () => ask({}))).text).toBe('g');
        expect(fake.requests).toHaveLength(7);
        // ... and each one gets its own answer back
        expect((await runWithTenant('org-a', () => ask({}))).text).toBe('f');
        expect((await runWithTenant('org-b', () => ask({}))).text).toBe('g');
        expect((await ask({})).text).toBe('a');
        expect(fake.requests).toHaveLength(7);
    });

    it('share "organization" lets the users of one organization share an answer, but never two organizations', async () => {
        const { fake, client } = setup(['shared', 'other org']);
        const shared = { ...CACHE, share: 'organization' as const };
        const ask = (userId: string) => client.chat(question, { purpose: 'faq', userId, cache: shared });
        expect((await runWithTenant('org-a', () => ask('u1'))).text).toBe('shared');
        expect((await runWithTenant('org-a', () => ask('u2'))).cached).toBe(true);
        expect((await runWithTenant('org-b', () => ask('u3'))).text).toBe('other org');
        expect(fake.requests).toHaveLength(2);
    });

    it('callers that ask the same new question at once share one call to the model', async () => {
        const { fake, client } = setup(['only one']);
        const context = { purpose: 'faq', userId: 'u1', cache: CACHE };
        const answers = await Promise.all(Array.from({ length: 10 }, () => client.chat(question, context)));
        expect(answers.map(answer => answer.text)).toEqual(Array(10).fill('only one'));
        expect(fake.requests).toHaveLength(1);
        // The nine that waited did not pay: they are marked as cached
        expect(answers.filter(answer => answer.cached === true)).toHaveLength(9);
    });

    it('a failed call is not cached; the tags remove the answers; structured output works with it', async () => {
        const failing = new FakeProvider({ replies: [{ error: new Error('model down') }, 'one', 'two'] });
        const client = new AIClient(failing, { profile: 'default' });
        const context = { purpose: 'faq', userId: 'u1', cache: { ...CACHE, tags: ['faq'] } };
        await expect(client.chat(question, context)).rejects.toThrow('model down');
        expect((await client.chat(question, context)).text).toBe('one');
        expect((await client.chat(question, context)).cached).toBe(true);
        expect(await cacheNamespace('ai').invalidateTag('faq')).toBe(1);
        expect((await client.chat(question, context)).text).toBe('two');

        const schema: JsonSchema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };
        const structuredFake = new FakeProvider({ replies: ['{"ok": true}'] });
        const structuredClient = new AIClient(structuredFake, { profile: 'default' });
        const structuredContext = { purpose: 'faq', userId: 'u1', cache: CACHE };
        expect((await structuredClient.structured(question, schema, structuredContext)).value).toEqual({ ok: true });
        expect((await structuredClient.structured(question, schema, structuredContext)).value).toEqual({ ok: true });
        expect(structuredFake.requests).toHaveLength(1);
    });

    it('refuses cache options that make no sense, before anything is sent', async () => {
        const { fake, client } = setup();
        await expect(client.chat(question, { purpose: 'faq', cache: { ...CACHE, ttlSeconds: 0 } })).rejects.toThrow(AIConfigError);
        await expect(client.chat(question, { purpose: 'faq', cache: { ...CACHE, ttlSeconds: NaN } })).rejects.toThrow(AIConfigError);
        await expect(client.chat(question, { purpose: 'faq', cache: { ...CACHE, promptVersion: '  ' } })).rejects.toThrow(AIConfigError);
        expect(fake.requests).toHaveLength(0);
    });

    it('the key is a hash that changes with everything that changes the answer and is the same otherwise', () => {
        const base = aiCacheKey('default', 'fake', 'm', question, CACHE, 'u1');
        expect(base).toMatch(/^chat:[0-9a-f]{64}$/);
        expect(aiCacheKey('default', 'fake', 'm', question, CACHE, 'u1')).toBe(base);
        expect(aiCacheKey('other', 'fake', 'm', question, CACHE, 'u1')).not.toBe(base);
        expect(aiCacheKey('default', 'other', 'm', question, CACHE, 'u1')).not.toBe(base);
        expect(aiCacheKey('default', 'fake', 'x', question, CACHE, 'u1')).not.toBe(base);
        expect(aiCacheKey('default', 'fake', 'm', question, CACHE, 'u2')).not.toBe(base);
        expect(aiCacheKey('default', 'fake', 'm', question, CACHE, null)).not.toBe(base);
        expect(aiCacheKey('default', 'fake', 'm', { ...question, system: 'be brief' }, CACHE, 'u1')).not.toBe(base);
        expect(aiCacheKey('default', 'fake', 'm', { ...question, maxTokens: 10, toolChoice: 'none', tools: [], responseFormat: { type: 'json' } }, CACHE, 'u1')).not.toBe(base);
        // The prompt is inside the hash, never readable in the key
        expect(base).not.toContain('Tenshi');
        // share organization: the user does not count
        const shared = { ...CACHE, share: 'organization' as const };
        expect(aiCacheKey('default', 'fake', 'm', question, shared, 'u1')).toBe(aiCacheKey('default', 'fake', 'm', question, shared, 'u2'));
    });
});
