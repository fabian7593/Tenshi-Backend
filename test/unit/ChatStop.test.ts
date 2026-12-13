import { AIHttpClient, FetchLike } from '@TenshiJS/ai/http/AIHttpClient';
import { resetSharedLimiters } from '@TenshiJS/ai/http/ConcurrencyLimiter';
import { AIClient, estimateTextTokens, stoppedResult } from '@TenshiJS/ai/AIClient';
import { AIChatResult, usageOf } from '@TenshiJS/ai/AITypes';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { MemoryUsageRecorder } from '@TenshiJS/ai/usage/UsageRecorder';
import { AICallOutcome, CALL_OVERHEAD_TOKENS, MESSAGE_OVERHEAD_TOKENS, useCreditMeter } from '@TenshiJS/ai/usage/CreditMeter';
import { HISTORY_KINDS } from '@TenshiJS/ai/memory/ConversationStore';

/*
    3.1.6: the live chat with "Stop". The signal of the request stops the reading of the provider
    (no error, no retry), the answer is what was generated (finishReason "stopped") and only that is
    charged: the count the provider sent, or an estimate near the real count, never more than the hold.
*/

const context = { purpose: 'test', userId: 'user-1' };

function httpWith(fetchImpl: FetchLike) {
    return new AIHttpClient({
        provider: 'testai', baseUrl: 'https://api.example.com/v1/', timeoutMs: 1000, maxRetries: 2, retryBaseDelayMs: 1,
        maxConcurrency: 4, secrets: [], fetchImpl, sleep: async () => undefined,
    });
}

const streamOf = (body: AsyncIterable<string>) => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => '', body });

beforeEach(() => resetSharedLimiters());

describe('3.1.6: the stream stops where the person stopped it', () => {
    it('stops reading the provider without an error or a retry, and closes its connection', async () => {
        const stop = new AbortController();
        let seenSignal: AbortSignal | null = null;
        async function* body() {
            yield 'data: 1\n';
            yield 'data: 2\n';
            yield 'data: 3\n';
        }
        let calls = 0;
        const http = httpWith(async (_url, init: any) => { calls++; seenSignal = init.signal; return streamOf(body()) as any; });
        const lines: string[] = [];
        await http.postStream('x', {}, {}, line => {
            lines.push(line);
            stop.abort();
        }, stop.signal);
        expect(lines).toEqual(['data: 1']);
        expect(calls).toBe(1);
        // The connection to the provider is aborted too: it stops generating
        expect(seenSignal!.aborted).toBe(true);
    });

    it('a stream that breaks because it was stopped is not an error; stopped before it starts, nothing is sent', async () => {
        const stop = new AbortController();
        async function* body() {
            yield 'data: 1\n';
            throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
        }
        const lines: string[] = [];
        await expect(httpWith(async () => streamOf(body()) as any).postStream('x', {}, {}, line => {
            lines.push(line);
            stop.abort();
        }, stop.signal)).resolves.toBeUndefined();
        expect(lines).toEqual(['data: 1']);

        let calls = 0;
        await httpWith(async () => { calls++; return streamOf(body()) as any; }).postStream('x', {}, {}, () => undefined, stop.signal);
        expect(calls).toBe(0);
    });

    it('estimates the tokens near the real count in every language', () => {
        expect(estimateTextTokens('')).toBe(0);
        expect(estimateTextTokens('Hello world!')).toBe(3);
        expect(estimateTextTokens('你好世界')).toBe(4);
        expect(estimateTextTokens('canción')).toBe(Math.ceil(6 / 4) + 1);
    });

    it('charges a stopped answer the count of the provider, or the estimate, never more than the hold', () => {
        const request = { system: 'Be brief.', messages: [{ role: 'user' as const, content: 'Tell me a long story' }] };
        const estimate = { operation: 'chat' as const, provider: 'fake', model: 'm', inputTokens: 500, outputTokens: 100 };
        const base: AIChatResult = { text: 'Once upon a time', toolCalls: [{ id: 't', name: 'x', arguments: {} }], finishReason: 'other', usage: usageOf(0, 0), model: 'm', provider: 'fake', latencyMs: 5 };

        // Without a count (OpenAI, Ollama): the estimate of the request and of the text
        const guessed = stoppedResult(base, request, estimate);
        const input = estimateTextTokens('Be brief.') + estimateTextTokens('Tell me a long story') + 2 * MESSAGE_OVERHEAD_TOKENS + CALL_OVERHEAD_TOKENS;
        expect(guessed.usage).toEqual({ inputTokens: input, outputTokens: estimateTextTokens('Once upon a time'), totalTokens: input + 4 });
        expect(guessed.finishReason).toBe('stopped');
        expect(guessed.toolCalls).toEqual([]);

        // The count of the provider wins (Anthropic sends the input at the start)
        expect(stoppedResult({ ...base, usage: usageOf(42, 9) }, request, estimate).usage).toEqual(expect.objectContaining({ inputTokens: 42, outputTokens: 9 }));
        // Never more than the hold
        const long = stoppedResult({ ...base, text: 'x'.repeat(4000) }, request, { ...estimate, inputTokens: 10 });
        expect(long.usage).toEqual(expect.objectContaining({ inputTokens: 10, outputTokens: 100 }));
    });

    it('the fake provider stops between the pieces and answers what it delivered', async () => {
        const fake = new FakeProvider({ replies: ['one two three four'], streamDelayMs: 1 });
        const stop = new AbortController();
        const pieces: string[] = [];
        const result = await fake.chatStream({ messages: [], signal: stop.signal }, piece => {
            pieces.push(piece);
            if (pieces.length === 2) stop.abort();
        });
        expect(pieces).toEqual(['one ', 'two ']);
        expect(result.text).toBe('one two ');
        expect(result.usage.outputTokens).toBe(0);
    });

    it('the client charges only what was generated, and nothing when stopped before it was sent', async () => {
        const outcomes: Array<AICallOutcome | null> = [];
        useCreditMeter({ reserve: async () => ({ settle: async (outcome: AICallOutcome) => { outcomes.push(outcome); return 1; }, release: async () => { outcomes.push(null); } }) });
        try {
            const fake = new FakeProvider({ replies: ['alpha beta gamma delta'], streamDelayMs: 1 });
            const recorder = new MemoryUsageRecorder();
            const client = new AIClient(fake, { profile: 'fast', recorder, prices: {}, maxOutputTokens: 1000 });
            const stop = new AbortController();
            const pieces: string[] = [];
            const result = await client.chatStream({ messages: [{ role: 'user', content: 'go' }], signal: stop.signal }, context, piece => {
                pieces.push(piece);
                stop.abort();
            });
            expect(result.text).toBe('alpha ');
            expect(result.finishReason).toBe('stopped');
            expect(outcomes).toHaveLength(1);
            expect(outcomes[0]!.usage.outputTokens).toBe(estimateTextTokens('alpha '));
            expect(recorder.entries[0]).toEqual(expect.objectContaining({ status: 'ok' }));

            // Stopped before: the provider is never called and nothing is charged
            const calls = fake.requests.length;
            const early = await client.chatStream({ messages: [{ role: 'user', content: 'go' }], signal: stop.signal }, context, () => undefined);
            expect(early).toEqual(expect.objectContaining({ text: '', finishReason: 'stopped', usage: usageOf(0, 0) }));
            expect(fake.requests.length).toBe(calls);
            expect(outcomes[1]!.usage).toEqual(usageOf(0, 0));
        } finally {
            useCreditMeter(null);
        }
    });

    it('a stopped answer stays history for the model', () => {
        expect(HISTORY_KINDS).toContain('stopped');
    });
});
