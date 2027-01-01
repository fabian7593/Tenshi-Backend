import { FetchLike } from '@TenshiJS/ai/http/AIHttpClient';
import { resetSharedLimiters } from '@TenshiJS/ai/http/ConcurrencyLimiter';
import { HttpProviderOptions } from '@TenshiJS/ai/providers/IAIProvider';
import { OpenAICompatibleProvider, toOpenAIMessages } from '@TenshiJS/ai/providers/OpenAICompatibleProvider';
import { OllamaProvider } from '@TenshiJS/ai/providers/OllamaProvider';
import { AnthropicProvider, ANTHROPIC_VERSION, toAnthropicMessages } from '@TenshiJS/ai/providers/AnthropicProvider';
import { GeminiProvider, toGeminiSchema } from '@TenshiJS/ai/providers/GeminiProvider';
import { AIChatRequest } from '@TenshiJS/ai/AITypes';
import { AIError } from '@TenshiJS/ai/AIErrors';

/*
    Every adapter with a fetch double: what it sends (address, headers, body) and how it normalizes
    what the provider answers. No network.
*/

const KEY = 'test-key-not-real-abcdef';

function recorder(...answers: Array<unknown>) {
    const calls: Array<{ url: string; init: any; body: any }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
        calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
        const answer = answers.shift();
        if (answer instanceof Error) throw answer;
        const { status = 200, body, stream } = answer as any;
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
        name: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: KEY, model: 'model-a', embeddingModel: 'embed-a',
        temperature: 0.2, maxTokens: 256, timeoutMs: 1000, maxRetries: 1, retryBaseDelayMs: 1, maxConcurrency: 2,
        fetchImpl, sleep: async () => undefined, ...extra,
    };
}

/** A conversation with a tool round trip, the same for every provider. */
const TOOL_CONVERSATION: AIChatRequest = {
    system: 'Be brief.',
    messages: [
        { role: 'user', content: 'Weather in Lima?' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'weather', arguments: { city: 'Lima' } }] },
        { role: 'tool', content: '{"celsius":19}', toolCallId: 'call_1', toolName: 'weather' },
    ],
    tools: [{ name: 'weather', description: 'Current weather', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'], additionalProperties: false } }],
};

beforeEach(() => resetSharedLimiters());

describe('OpenAI-compatible adapter (OpenAI, Groq, Together, LM Studio, vLLM, Ollama /v1)', () => {
    it('maps messages, tools, JSON schema and the key header', async () => {
        const { calls, fetchImpl } = recorder({ body: { model: 'model-a-2026', choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } } });
        const provider = new OpenAICompatibleProvider(options(fetchImpl));
        const result = await provider.chat({ ...TOOL_CONVERSATION, responseFormat: { type: 'json', schema: { type: 'object' }, name: 'task' }, temperature: 0 });

        expect(calls[0].url).toBe('https://api.example.com/v1/chat/completions');
        expect(calls[0].init.headers.Authorization).toBe(`Bearer ${KEY}`);
        expect(calls[0].init.body).not.toContain(KEY);
        expect(calls[0].body).toEqual(expect.objectContaining({ model: 'model-a', temperature: 0, max_tokens: 256, tool_choice: 'auto' }));
        expect(calls[0].body.messages).toEqual([
            { role: 'system', content: 'Be brief.' },
            { role: 'user', content: 'Weather in Lima?' },
            { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'weather', arguments: '{"city":"Lima"}' } }] },
            { role: 'tool', tool_call_id: 'call_1', content: '{"celsius":19}' },
        ]);
        expect(calls[0].body.tools[0]).toEqual({ type: 'function', function: expect.objectContaining({ name: 'weather' }) });
        expect(calls[0].body.response_format).toEqual({ type: 'json_schema', json_schema: { name: 'task', schema: { type: 'object' } } });
        expect(result).toEqual(expect.objectContaining({ text: 'ok', finishReason: 'stop', model: 'model-a-2026', provider: 'openai',
                                                         usage: { inputTokens: 12, outputTokens: 3, totalTokens: 15 } }));
    });

    it('parses tool calls (arguments as JSON text) and other finish reasons', async () => {
        const { fetchImpl } = recorder(
            { body: { choices: [{ message: { content: null, tool_calls: [{ id: 'c9', function: { name: 'weather', arguments: '{"city":"Quito"}' } }, { function: { name: 'bad', arguments: '{oops' } }] }, finish_reason: 'tool_calls' }] } },
            { body: { choices: [{ message: { content: [{ type: 'text', text: 'cut' }] }, finish_reason: 'length' }] } },
            { body: { choices: [] } },
        );
        const provider = new OpenAICompatibleProvider(options(fetchImpl, { apiKey: '' }));
        const withTools = await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
        expect(withTools.finishReason).toBe('tool_calls');
        expect(withTools.toolCalls[0]).toEqual({ id: 'c9', name: 'weather', arguments: { city: 'Quito' } });
        expect(withTools.toolCalls[1].arguments).toEqual({});
        expect(withTools.toolCalls[1].id).toMatch(/^call_/);
        const cut = await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
        expect(cut).toEqual(expect.objectContaining({ text: 'cut', finishReason: 'length' }));
        await expect(provider.chat({ messages: [{ role: 'user', content: 'x' }] })).rejects.toMatchObject({ code: 'invalid_response' });
        expect(toOpenAIMessages({ messages: [{ role: 'user', content: 'hi' }] })).toEqual([{ role: 'user', content: 'hi' }]);
    });

    it('embeds in the order of the inputs and needs an embedding model', async () => {
        const { calls, fetchImpl } = recorder({ body: { model: 'embed-a', data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }], usage: { prompt_tokens: 4, total_tokens: 4 } } });
        const provider = new OpenAICompatibleProvider(options(fetchImpl));
        const result = await provider.embed({ input: ['a', 'b'] });
        expect(calls[0].url).toBe('https://api.example.com/v1/embeddings');
        expect(calls[0].body).toEqual({ model: 'embed-a', input: ['a', 'b'] });
        expect(result.vectors).toEqual([[1, 0], [0, 1]]);
        expect(result.usage.inputTokens).toBe(4);
        await expect(new OpenAICompatibleProvider(options(fetchImpl, { embeddingModel: '' })).embed({ input: ['a'] })).rejects.toMatchObject({ code: 'config' });
        expect(() => new OpenAICompatibleProvider(options(fetchImpl, { baseUrl: '' }))).toThrow('BASE_URL');
    });

    it('streams Server-Sent Events, with text pieces, tool call pieces and the usage', async () => {
        const events = [
            'data: {"model":"model-a","choices":[{"delta":{"content":"Hel"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"wea","arguments":"{\\"ci"}}]}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"ther","arguments":"ty\\":\\"Lima\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
            ': keep-alive\n\ndata: not json\n\n',
            'data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}\n\ndata: [DONE]\n\n',
        ];
        const { calls, fetchImpl } = recorder({ stream: events });
        const pieces: string[] = [];
        const result = await new OpenAICompatibleProvider(options(fetchImpl)).chatStream({ messages: [{ role: 'user', content: 'x' }] }, piece => pieces.push(piece));
        expect(calls[0].body).toEqual(expect.objectContaining({ stream: true, stream_options: { include_usage: true } }));
        expect(pieces).toEqual(['Hel', 'lo']);
        expect(result.text).toBe('Hello');
        expect(result.toolCalls).toEqual([{ id: 'c1', name: 'weather', arguments: { city: 'Lima' } }]);
        expect(result.finishReason).toBe('tool_calls');
        expect(result.usage).toEqual({ inputTokens: 5, outputTokens: 2, totalTokens: 7 });
    });

    it('retries a 429 and reports a 401 without the key', async () => {
        const { calls, fetchImpl } = recorder({ status: 429, body: { error: { message: 'rate' } } }, { body: { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] } });
        expect((await new OpenAICompatibleProvider(options(fetchImpl)).chat({ messages: [{ role: 'user', content: 'x' }] })).text).toBe('ok');
        expect(calls).toHaveLength(2);

        const denied = recorder({ status: 401, body: { error: { message: `Incorrect API key provided: ${KEY}` } } });
        const failure: AIError = await new OpenAICompatibleProvider(options(denied.fetchImpl)).chat({ messages: [{ role: 'user', content: 'x' }] }).catch(e => e);
        expect(failure.code).toBe('unauthorized');
        expect(`${failure.message} ${failure.detail}`).not.toContain(KEY);
    });
});

describe('Ollama adapter (native API)', () => {
    const ollama = (fetchImpl: FetchLike, extra: Partial<HttpProviderOptions> = {}) =>
        new OllamaProvider(options(fetchImpl, { name: 'ollama', baseUrl: 'http://127.0.0.1:11434', apiKey: '', model: 'qwen2.5:7b-instruct', embeddingModel: 'nomic-embed-text', ...extra }));

    it('maps options, tools and the JSON schema in format', async () => {
        const { calls, fetchImpl } = recorder({ body: { model: 'qwen2.5:7b-instruct', message: { role: 'assistant', content: '{"a":1}' }, done: true, done_reason: 'stop', prompt_eval_count: 30, eval_count: 6 } });
        const result = await ollama(fetchImpl).chat({ ...TOOL_CONVERSATION, responseFormat: { type: 'json', schema: { type: 'object' } }, maxTokens: 64 });
        expect(calls[0].url).toBe('http://127.0.0.1:11434/api/chat');
        expect(calls[0].init.headers.Authorization).toBeUndefined();
        expect(calls[0].body).toEqual(expect.objectContaining({ model: 'qwen2.5:7b-instruct', stream: false, format: { type: 'object' }, options: { temperature: 0.2, num_predict: 64 } }));
        expect(calls[0].body.messages[2]).toEqual({ role: 'assistant', content: '', tool_calls: [{ function: { name: 'weather', arguments: { city: 'Lima' } } }] });
        expect(calls[0].body.messages[3]).toEqual({ role: 'tool', content: '{"celsius":19}', tool_name: 'weather' });
        expect(result).toEqual(expect.objectContaining({ text: '{"a":1}', finishReason: 'stop', provider: 'ollama', usage: { inputTokens: 30, outputTokens: 6, totalTokens: 36 } }));
    });

    it('gives ids to the tool calls, asks "json" without a schema, and omits tools with toolChoice none', async () => {
        const { calls, fetchImpl } = recorder(
            { body: { message: { content: '', tool_calls: [{ function: { name: 'weather', arguments: { city: 'Lima' } } }] }, done_reason: 'stop' } },
            { body: { message: { content: 'x' }, done_reason: 'length' } },
            { body: {} },
        );
        const provider = ollama(fetchImpl);
        const result = await provider.chat({ ...TOOL_CONVERSATION, responseFormat: { type: 'json' } });
        expect(calls[0].body.format).toBe('json');
        expect(result.finishReason).toBe('tool_calls');
        expect(result.toolCalls[0]).toEqual(expect.objectContaining({ name: 'weather', arguments: { city: 'Lima' } }));
        expect(result.toolCalls[0].id).toMatch(/^call_/);
        expect((await provider.chat({ ...TOOL_CONVERSATION, toolChoice: 'none' })).finishReason).toBe('length');
        expect(calls[1].body.tools).toBeUndefined();
        await expect(provider.chat({ messages: [{ role: 'user', content: 'x' }] })).rejects.toMatchObject({ code: 'invalid_response' });
    });

    it('embeds with /api/embed and explains what to install when there is no embedding model', async () => {
        const { calls, fetchImpl } = recorder({ body: { model: 'nomic-embed-text', embeddings: [[0.1, 0.2], [0.3, 0.4]], prompt_eval_count: 8 } }, { body: { embeddings: [[1]] } });
        const result = await ollama(fetchImpl).embed({ input: ['a', 'b'] });
        expect(calls[0].url).toBe('http://127.0.0.1:11434/api/embed');
        expect(result.vectors).toEqual([[0.1, 0.2], [0.3, 0.4]]);
        await expect(ollama(fetchImpl).embed({ input: ['a', 'b'] })).rejects.toMatchObject({ code: 'invalid_response' });
        await expect(ollama(fetchImpl, { embeddingModel: '' }).embed({ input: ['a'] })).rejects.toThrow('ollama pull');
    });

    it('streams one JSON object per line, and says how to start Ollama when it is not running', async () => {
        const lines = ['{"model":"m","message":{"content":"Ho"},"done":false}\n', '{"message":{"content":"la"},"done":false}\n',
                       'garbage\n', '{"message":{"content":""},"done":true,"done_reason":"stop","prompt_eval_count":3,"eval_count":2}\n'];
        const pieces: string[] = [];
        const result = await ollama(recorder({ stream: lines }).fetchImpl).chatStream({ messages: [{ role: 'user', content: 'x' }] }, p => pieces.push(p));
        expect(pieces).toEqual(['Ho', 'la']);
        expect(result).toEqual(expect.objectContaining({ text: 'Hola', model: 'm', finishReason: 'stop', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } }));

        const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
        const failure = await ollama(recorder(refused).fetchImpl).chat({ messages: [{ role: 'user', content: 'x' }] }).catch(e => e);
        expect(failure.code).toBe('unavailable');
        expect(failure.message).toContain('ollama serve');
    });

    it('reads a long answer as it is written, because Node drops a request that has not begun after five minutes', async () => {
        const slow = recorder({ stream: ['{"model":"m","message":{"content":"{}"},"done":false}\n', '{"message":{"content":""},"done":true,"done_reason":"stop"}\n'] });
        const result = await ollama(slow.fetchImpl, { timeoutMs: 900_000 }).chat({ messages: [{ role: 'user', content: 'x' }], responseFormat: { type: 'json' } });
        expect(result).toEqual(expect.objectContaining({ text: '{}', finishReason: 'stop' }));
        expect(slow.calls[0].body).toEqual(expect.objectContaining({ stream: true, format: 'json' }));
    });

    it('lists the installed models with their capabilities', async () => {
        const { fetchImpl } = recorder({ body: { models: [{ name: 'qwen2.5:7b-instruct', capabilities: ['completion', 'tools'] }, { model: 'old' }] } });
        expect(await ollama(fetchImpl).listModels()).toEqual([
            { name: 'qwen2.5:7b-instruct', capabilities: ['completion', 'tools'] }, { name: 'old', capabilities: [] },
        ]);
    });
});

describe('Anthropic adapter (Messages API)', () => {
    const anthropic = (fetchImpl: FetchLike) => new AnthropicProvider(options(fetchImpl, { name: 'anthropic', baseUrl: 'https://api.anthropic.example', model: 'model-c' }));

    it('sends the system prompt as a field, tool_use / tool_result blocks and the version header', async () => {
        const { calls, fetchImpl } = recorder({ body: { model: 'model-c', content: [{ type: 'text', text: 'Hi ' }, { type: 'text', text: 'there' }], stop_reason: 'end_turn', usage: { input_tokens: 9, output_tokens: 2 } } });
        const result = await anthropic(fetchImpl).chat({ ...TOOL_CONVERSATION, messages: [...TOOL_CONVERSATION.messages, { role: 'tool', content: 'second', toolCallId: 'call_2' }], toolChoice: 'required' });
        expect(calls[0].url).toBe('https://api.anthropic.example/v1/messages');
        expect(calls[0].init.headers).toEqual(expect.objectContaining({ 'x-api-key': KEY, 'anthropic-version': ANTHROPIC_VERSION }));
        expect(calls[0].body.system).toBe('Be brief.');
        expect(calls[0].body.max_tokens).toBe(256);
        expect(calls[0].body.tool_choice).toEqual({ type: 'any' });
        expect(calls[0].body.tools[0]).toEqual(expect.objectContaining({ name: 'weather', input_schema: expect.any(Object) }));
        expect(calls[0].body.messages[1]).toEqual({ role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'weather', input: { city: 'Lima' } }] });
        // Both results of the turn travel in one user message
        expect(calls[0].body.messages[2]).toEqual({ role: 'user', content: [
            { type: 'tool_result', tool_use_id: 'call_1', content: '{"celsius":19}' },
            { type: 'tool_result', tool_use_id: 'call_2', content: 'second' },
        ] });
        expect(result).toEqual(expect.objectContaining({ text: 'Hi there', finishReason: 'stop', usage: { inputTokens: 9, outputTokens: 2, totalTokens: 11 } }));
    });

    it('normalizes tool_use answers and max_tokens, has no embeddings and needs its key', async () => {
        const { fetchImpl } = recorder(
            { body: { content: [{ type: 'tool_use', id: 'tu_1', name: 'weather', input: { city: 'Cusco' } }], stop_reason: 'tool_use' } },
            { body: { content: [{ type: 'text', text: 'long' }], stop_reason: 'max_tokens' } },
            { body: { nothing: true } },
        );
        const provider = anthropic(fetchImpl);
        const tools = await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
        expect(tools.toolCalls).toEqual([{ id: 'tu_1', name: 'weather', arguments: { city: 'Cusco' } }]);
        expect(tools.finishReason).toBe('tool_calls');
        expect((await provider.chat({ messages: [{ role: 'user', content: 'x' }] })).finishReason).toBe('length');
        await expect(provider.chat({ messages: [{ role: 'user', content: 'x' }] })).rejects.toMatchObject({ code: 'invalid_response' });
        await expect(provider.embed()).rejects.toMatchObject({ code: 'not_supported' });
        expect(() => new AnthropicProvider(options(fetchImpl, { apiKey: '' }))).toThrow('TENSHI_AI_ANTHROPIC_API_KEY');
        expect(toAnthropicMessages({ messages: [{ role: 'system', content: 'S2' }, { role: 'user', content: 'u' }], system: 'S1' }))
            .toEqual({ system: 'S1\n\nS2', messages: [{ role: 'user', content: 'u' }] });
    });
});

describe('Gemini adapter (generateContent)', () => {
    const gemini = (fetchImpl: FetchLike) => new GeminiProvider(options(fetchImpl, { name: 'gemini', baseUrl: 'https://gemini.example/v1beta', model: 'models/model-g', embeddingModel: 'embed-g' }));

    it('sends contents with the model role, the system instruction, function declarations and the key in a header', async () => {
        const { calls, fetchImpl } = recorder({ body: { modelVersion: 'model-g-001', candidates: [{ content: { parts: [{ text: 'Sunny' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 1, totalTokenCount: 8 } } });
        const result = await gemini(fetchImpl).chat({ ...TOOL_CONVERSATION, responseFormat: { type: 'json' } });
        expect(calls[0].url).toBe('https://gemini.example/v1beta/models/model-g:generateContent');
        expect(calls[0].url).not.toContain(KEY);
        expect(calls[0].init.headers['x-goog-api-key']).toBe(KEY);
        expect(calls[0].body.systemInstruction).toEqual({ parts: [{ text: 'Be brief.' }] });
        expect(calls[0].body.generationConfig).toEqual({ temperature: 0.2, maxOutputTokens: 256, responseMimeType: 'application/json' });
        expect(calls[0].body.contents).toEqual([
            { role: 'user', parts: [{ text: 'Weather in Lima?' }] },
            { role: 'model', parts: [{ functionCall: { name: 'weather', args: { city: 'Lima' } } }] },
            { role: 'user', parts: [{ functionResponse: { name: 'weather', response: { celsius: 19 } } }] },
        ]);
        // additionalProperties is not accepted by Gemini: removed
        expect(calls[0].body.tools[0].functionDeclarations[0].parameters).toEqual({ type: 'object', properties: { city: { type: 'string' } }, required: ['city'] });
        expect(calls[0].body.toolConfig).toEqual({ functionCallingConfig: { mode: 'AUTO' } });
        expect(result).toEqual(expect.objectContaining({ text: 'Sunny', finishReason: 'stop', model: 'model-g-001', usage: { inputTokens: 7, outputTokens: 1, totalTokens: 8 } }));
    });

    it('normalizes function calls, safety blocks and embeddings', async () => {
        const { calls, fetchImpl } = recorder(
            { body: { candidates: [{ content: { parts: [{ functionCall: { name: 'weather', args: { city: 'Bogota' } } }] }, finishReason: 'STOP' }] } },
            { body: { promptFeedback: { blockReason: 'SAFETY' } } },
            { body: { candidates: [{ content: { parts: [{ text: '' }] }, finishReason: 'SAFETY' }] } },
            { body: { embeddings: [{ values: [1, 2] }, { values: [3, 4] }] } },
            { body: {} },
        );
        const provider = gemini(fetchImpl);
        const call = await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
        expect(call.toolCalls[0]).toEqual(expect.objectContaining({ name: 'weather', arguments: { city: 'Bogota' } }));
        expect(call.finishReason).toBe('tool_calls');
        expect((await provider.chat({ messages: [{ role: 'user', content: 'x' }] })).finishReason).toBe('content_filter');
        expect((await provider.chat({ messages: [{ role: 'user', content: 'x' }] })).finishReason).toBe('content_filter');
        const embedded = await provider.embed({ input: ['a', 'b'] });
        expect(calls[3].url).toBe('https://gemini.example/v1beta/models/embed-g:batchEmbedContents');
        expect(calls[3].body.requests[0]).toEqual({ model: 'models/embed-g', content: { parts: [{ text: 'a' }] } });
        expect(embedded.vectors).toEqual([[1, 2], [3, 4]]);
        await expect(provider.chat({ messages: [{ role: 'user', content: 'x' }] })).rejects.toMatchObject({ code: 'invalid_response' });
        expect(() => new GeminiProvider(options(fetchImpl, { apiKey: '' }))).toThrow('TENSHI_AI_GEMINI_API_KEY');
        expect(toGeminiSchema({ type: ['string', 'null'], description: 'd', $schema: 'x' })).toEqual({ type: 'string', nullable: true, description: 'd' });
    });
});
