import { FetchLike } from '@TenshiJS/ai/http/AIHttpClient';
import { resetSharedLimiters } from '@TenshiJS/ai/http/ConcurrencyLimiter';
import { HttpProviderOptions } from '@TenshiJS/ai/providers/IAIProvider';
import { OpenAICompatibleProvider, isOfficialOpenAI } from '@TenshiJS/ai/providers/OpenAICompatibleProvider';
import { AnthropicProvider, acceptsSampling, anthropicUsage } from '@TenshiJS/ai/providers/AnthropicProvider';
import { GeminiProvider, geminiUsage } from '@TenshiJS/ai/providers/GeminiProvider';

/*
    The AI adapters against the current documentation of each provider (fetch doubles, no network):
    the parameters the newest models refuse, the cache and thinking tokens, and the streaming of
    Anthropic and Gemini.
*/

const KEY = 'test-key-not-real-abcdef';

function recorder(...answers: Array<{ status?: number; body?: unknown; stream?: string[] }>) {
    const calls: Array<{ url: string; init: any; body: any }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
        calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
        const { status = 200, body, stream } = answers.shift() ?? {};
        return {
            ok: status < 300, status, headers: { get: () => null },
            text: async () => JSON.stringify(body ?? {}),
            body: stream ? (async function* () { for (const chunk of stream) yield chunk; })() : undefined,
        };
    };
    return { calls, fetchImpl };
}

function options(fetchImpl: FetchLike, extra: Partial<HttpProviderOptions> = {}): HttpProviderOptions {
    return {
        name: 'anthropic', baseUrl: 'https://api.example.com', apiKey: KEY, model: 'claude-sonnet-5-5', embeddingModel: '',
        temperature: 0.2, maxTokens: 256, timeoutMs: 1000, maxRetries: 0, retryBaseDelayMs: 1, maxConcurrency: 2,
        fetchImpl, sleep: async () => undefined, ...extra,
    };
}

beforeEach(() => resetSharedLimiters());

describe('OpenAI: max_completion_tokens only on the API of OpenAI', () => {
    it('recognizes api.openai.com and nothing else', () => {
        expect(isOfficialOpenAI('https://api.openai.com/v1')).toBe(true);
        expect(isOfficialOpenAI('https://api.groq.com/openai/v1')).toBe(false);
        expect(isOfficialOpenAI('not a url')).toBe(false);
    });

    it('sends max_completion_tokens to OpenAI and max_tokens to a compatible server', async () => {
        const answer = { body: { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] } };
        const official = recorder(answer);
        await new OpenAICompatibleProvider(options(official.fetchImpl, { name: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'm' })).chat({ messages: [{ role: 'user', content: 'x' }] });
        expect(official.calls[0].body).toEqual(expect.objectContaining({ max_completion_tokens: 256 }));
        expect(official.calls[0].body).not.toHaveProperty('max_tokens');

        const compatible = recorder(answer);
        await new OpenAICompatibleProvider(options(compatible.fetchImpl, { name: 'groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'm' })).chat({ messages: [{ role: 'user', content: 'x' }] });
        expect(compatible.calls[0].body).toEqual(expect.objectContaining({ max_tokens: 256 }));
        expect(compatible.calls[0].body).not.toHaveProperty('max_completion_tokens');
    });
});

describe('Anthropic: sampling parameters, cache tokens and streaming', () => {
    it('sends the temperature only to the models that accept it', () => {
        for (const model of ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-mythos-5-2', 'claude-opus-4-7', 'claude-opus-4-8']) {
            expect(acceptsSampling(model)).toBe(false);
        }
        for (const model of ['claude-opus-4-6', 'claude-sonnet-4-6', 'claude-haiku-4-5', 'claude-sonnet-4-5-20250929', 'claude-opus-4-1', 'my-proxy-model']) {
            expect(acceptsSampling(model)).toBe(true);
        }
        const provider = new AnthropicProvider(options(recorder().fetchImpl));
        expect(provider.buildChatBody({ messages: [{ role: 'user', content: 'x' }], temperature: 0 })).not.toHaveProperty('temperature');
        expect(new AnthropicProvider(options(recorder().fetchImpl, { model: 'claude-sonnet-4-6' })).buildChatBody({ messages: [{ role: 'user', content: 'x' }] }))
            .toEqual(expect.objectContaining({ temperature: 0.2 }));
    });

    it('adds the cache reads and writes to the input and reports the cached part', async () => {
        expect(anthropicUsage({ input_tokens: 10, cache_read_input_tokens: 90, cache_creation_input_tokens: 5, output_tokens: 7 }))
            .toEqual({ inputTokens: 105, outputTokens: 7, totalTokens: 112, cachedInputTokens: 90 });
        expect(anthropicUsage(undefined)).toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
        const { fetchImpl } = recorder({ body: { content: [{ type: 'text', text: 'x' }], stop_reason: 'end_turn', usage: { input_tokens: 4, cache_read_input_tokens: 6, output_tokens: 1 } } });
        const result = await new AnthropicProvider(options(fetchImpl)).chat({ messages: [{ role: 'user', content: 'x' }] });
        expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 1, totalTokens: 11, cachedInputTokens: 6 });
    });

    const event = (type: string, data: Record<string, unknown>) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

    it('streams text deltas, a tool_use block in pieces and the usage', async () => {
        const { calls, fetchImpl } = recorder({ stream: [
            event('message_start', { message: { model: 'claude-sonnet-5-5', usage: { input_tokens: 12, cache_read_input_tokens: 8, output_tokens: 1 } } }),
            ': ping\n\n',
            event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
            event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Hel' } }),
            'data: {broken\n',
            event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'lo' } }),
            event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '' } }),
            event('content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'tu_1', name: 'weather', input: {} } }),
            event('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: '{"city":' } }),
            event('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: '"Lima"}' } }),
            event('content_block_delta', { index: 5, delta: { type: 'input_json_delta', partial_json: 'orphan' } }),
            event('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } }),
            event('message_stop', {}),
        ] });
        const pieces: string[] = [];
        const result = await new AnthropicProvider(options(fetchImpl)).chatStream({ messages: [{ role: 'user', content: 'x' }] }, piece => pieces.push(piece));
        expect(calls[0].body.stream).toBe(true);
        expect(pieces).toEqual(['Hel', 'lo']);
        expect(result).toEqual(expect.objectContaining({
            text: 'Hello', finishReason: 'tool_calls', model: 'claude-sonnet-5-5',
            toolCalls: [{ id: 'tu_1', name: 'weather', arguments: { city: 'Lima' } }],
            usage: { inputTokens: 20, outputTokens: 20, totalTokens: 40, cachedInputTokens: 8 },
        }));
    });

    it('a stream with an error event fails with its type only, and a plain stream ends with other when no stop reason came', async () => {
        const failing = recorder({ stream: [event('error', { error: { type: 'overloaded_error', message: 'secret prompt text' } })] });
        const error = await new AnthropicProvider(options(failing.fetchImpl)).chatStream({ messages: [{ role: 'user', content: 'x' }] }, () => undefined).catch(e => e);
        expect(error).toMatchObject({ code: 'invalid_response' });
        expect(String(error.message)).toContain('overloaded_error');
        expect(String(error.message)).not.toContain('secret prompt');

        const plain = recorder({ stream: [event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'hi' } })] });
        const result = await new AnthropicProvider(options(plain.fetchImpl)).chatStream({ messages: [{ role: 'user', content: 'x' }] }, () => undefined);
        expect(result).toEqual(expect.objectContaining({ text: 'hi', finishReason: 'other', model: 'claude-sonnet-5-5' }));
    });
});

describe('Gemini: thinking and cached tokens, and streaming', () => {
    const gemini = (fetchImpl: FetchLike) => new GeminiProvider(options(fetchImpl, { name: 'gemini', baseUrl: 'https://gemini.example/v1beta', model: 'models/model-g', embeddingModel: 'embed-g' }));

    it('counts the thinking tokens as output and keeps the cached prompt apart', () => {
        expect(geminiUsage({ promptTokenCount: 100, cachedContentTokenCount: 60, candidatesTokenCount: 10, thoughtsTokenCount: 30, totalTokenCount: 140 }))
            .toEqual({ inputTokens: 100, outputTokens: 40, totalTokens: 140, cachedInputTokens: 60 });
        expect(geminiUsage(undefined)).toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
    });

    it('leaves the summaries of the thinking out of the answer', async () => {
        const { fetchImpl } = recorder({ body: { candidates: [{ content: { parts: [{ text: 'thinking...', thought: true }, { text: 'Answer' }] }, finishReason: 'STOP' }] } });
        expect((await gemini(fetchImpl).chat({ messages: [{ role: 'user', content: 'x' }] })).text).toBe('Answer');
    });

    it('streams with alt=sse: text pieces, function calls, the finish reason and the last usage', async () => {
        const chunk = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
        const { calls, fetchImpl } = recorder({ stream: [
            chunk({ modelVersion: 'model-g-001', candidates: [{ content: { parts: [{ text: 'Sun' }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1 } }),
            'data: {broken\n',
            chunk({ candidates: [{ content: { parts: [{ text: 'ny' }, { functionCall: { name: 'weather', args: { city: 'Lima' } } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3, totalTokenCount: 8 } }),
            chunk({ candidates: [{ content: { parts: [{ text: '' }] } }] }),
        ] });
        const pieces: string[] = [];
        const result = await gemini(fetchImpl).chatStream({ messages: [{ role: 'user', content: 'x' }] }, piece => pieces.push(piece));
        expect(calls[0].url).toBe('https://gemini.example/v1beta/models/model-g:streamGenerateContent?alt=sse');
        expect(calls[0].init.headers['x-goog-api-key']).toBe(KEY);
        expect(pieces).toEqual(['Sun', 'ny']);
        expect(result).toEqual(expect.objectContaining({
            text: 'Sunny', finishReason: 'tool_calls', model: 'model-g-001', usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
            toolCalls: [expect.objectContaining({ name: 'weather', arguments: { city: 'Lima' } })],
        }));
    });

    it('a blocked prompt in a stream is a content_filter answer', async () => {
        const { fetchImpl } = recorder({ stream: ['data: {"promptFeedback":{"blockReason":"SAFETY"}}\n\n'] });
        expect(await gemini(fetchImpl).chatStream({ messages: [{ role: 'user', content: 'x' }] }, () => undefined)).toEqual(expect.objectContaining({ text: '', finishReason: 'content_filter' }));
    });
});
