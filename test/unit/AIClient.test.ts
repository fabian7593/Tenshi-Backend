import { AIClient } from '@TenshiJS/ai/AIClient';
import { AIError, AIStructuredOutputError } from '@TenshiJS/ai/AIErrors';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { MemoryUsageRecorder, costOf, DatabaseUsageRecorder, NoopUsageRecorder } from '@TenshiJS/ai/usage/UsageRecorder';
import { AITool } from '@TenshiJS/ai/tools/ToolLoop';
import { JsonSchema } from '@TenshiJS/ai/json/JsonSchema';
import { useCreditMeter } from '@TenshiJS/ai/usage/CreditMeter';
import { runWithTenant } from '@TenshiJS/tenancy/TenantContext';

const SCHEMA: JsonSchema = {
    type: 'object',
    properties: { title: { type: 'string' }, priority: { type: 'string', enum: ['low', 'high'] } },
    required: ['title', 'priority'],
    additionalProperties: false,
};
const context = { purpose: 'test', userId: 'user-1' };

function clientWith(fake: FakeProvider, extra: Partial<ConstructorParameters<typeof AIClient>[1]> = {}) {
    const recorder = new MemoryUsageRecorder();
    const client = new AIClient(fake, { profile: 'fast', recorder, prices: { 'fake-chat': { INPUT_PER_MILLION: 1, OUTPUT_PER_MILLION: 2 } }, ...extra });
    return { client, recorder };
}

describe('AIClient: accounting', () => {
    it('records one usage entry per call, with cost, profile and context (never the prompt)', async () => {
        const fake = new FakeProvider({ replies: [{ text: 'hi', usage: { inputTokens: 1000, outputTokens: 500 } }] });
        const { client, recorder } = clientWith(fake);
        await client.chat({ messages: [{ role: 'user', content: 'secret prompt' }] }, { ...context, runId: 'run-1' });
        expect(recorder.entries).toEqual([expect.objectContaining({
            userId: 'user-1', purpose: 'test', operation: 'chat', provider: 'fake', model: 'fake-chat', profile: 'fast',
            usage: { inputTokens: 1000, outputTokens: 500, totalTokens: 1500 }, costUsd: 0.002, status: 'ok', errorCode: null, runId: 'run-1',
        })]);
        expect(JSON.stringify(recorder.entries)).not.toContain('secret prompt');
    });

    it('records the organization of the request and the credits its hold charged (3.1.1)', async () => {
        const fake = new FakeProvider({ replies: ['one', 'two', 'three'] });
        const { client, recorder } = clientWith(fake);
        const charges = [4, 0];
        useCreditMeter({ reserve: async () => ({ settle: async () => charges.shift(), release: async () => undefined }) });
        try {
            await runWithTenant('org-1', () => client.chat({ messages: [{ role: 'user', content: 'a' }] }, context));
            // A free call (0 credits) keeps 0; a meter that answers nothing (an old fake) too
            await client.chat({ messages: [{ role: 'user', content: 'b' }] }, context);
            await client.chat({ messages: [{ role: 'user', content: 'c' }] }, context);
        } finally {
            useCreditMeter(null);
        }
        expect(recorder.entries.map(entry => [entry.organizationId, entry.credits ?? 0])).toEqual([['org-1', 4], [null, 0], [null, 0]]);
    });

    it('records failed calls with their code and rethrows them; a broken recorder never breaks a call', async () => {
        const fake = new FakeProvider({ replies: [{ error: new AIError('unavailable', 'down') }, 'ok'] });
        const { client, recorder } = clientWith(fake);
        await expect(client.chat({ messages: [] }, context)).rejects.toMatchObject({ code: 'unavailable' });
        expect(recorder.entries[0]).toEqual(expect.objectContaining({ status: 'error', errorCode: 'unavailable', costUsd: 0 }));

        const broken = new AIClient(fake, { profile: 'x', recorder: { record: async () => { throw new Error('db down'); } } });
        expect((await broken.chat({ messages: [] }, context)).text).toBe('ok');
        await expect(new AIClient(new FakeProvider({ replies: [{ error: new Error('plain') }] }), { profile: 'x' }).chat({ messages: [] }, context)).rejects.toThrow('plain');
    });

    it('limits the size of the input before sending anything', async () => {
        const fake = new FakeProvider();
        const { client } = clientWith(fake, { maxInputChars: 10 });
        await expect(client.chat({ system: 'abcdef', messages: [{ role: 'user', content: 'ghijkl' }] }, context)).rejects.toMatchObject({ code: 'limit' });
        await expect(client.embed(['12345678901'], context)).rejects.toMatchObject({ code: 'limit' });
        expect(fake.requests).toHaveLength(0);
        expect((await client.embed([], context)).vectors).toEqual([]);
        expect((await client.embed(['short'], context)).vectors[0]).toHaveLength(384);
    });

    it('a call the server measured itself brings its own bound of the whole request (3.1.18)', async () => {
        const fake = new FakeProvider();
        const { client } = clientWith(fake, { maxInputChars: 10 });
        const request = { system: 'abcdef', messages: [{ role: 'user' as const, content: 'ghijkl' }] };
        expect((await client.chat(request, { ...context, maxInputChars: 100 })).text).toBeDefined();
        await expect(client.chat(request, { ...context, maxInputChars: 11 })).rejects.toThrow('the window of the model');
        await expect(client.chat(request, context)).rejects.toThrow('AI.LIMITS.MAX_INPUT_CHARS');
        expect(fake.requests).toHaveLength(1);
    });

    it('streams with providers that can, and in one piece with the others', async () => {
        const { client } = clientWith(new FakeProvider({ replies: ['a b'] }));
        const pieces: string[] = [];
        expect((await client.chatStream({ messages: [] }, context, p => pieces.push(p))).text).toBe('a b');
        expect(pieces).toEqual(['a ', 'b']);

        const noStream = new FakeProvider({ replies: ['whole'] });
        (noStream as any).capabilities = { ...noStream.capabilities, streaming: false };
        const single: string[] = [];
        await clientWith(noStream).client.chatStream({ messages: [] }, context, p => single.push(p));
        expect(single).toEqual(['whole']);
    });

    it('computes costs from AI.PRICES (0 without a price)', () => {
        const usage = { inputTokens: 2_000_000, outputTokens: 1_000_000, totalTokens: 3_000_000 };
        expect(costOf('m', usage, { m: { INPUT_PER_MILLION: 0.5, OUTPUT_PER_MILLION: 1.5 } })).toBe(2.5);
        expect(costOf('unknown', usage, {})).toBe(0);
    });

    it('the database recorder never opens a connection (it skips while not connected)', async () => {
        await expect(new DatabaseUsageRecorder().record({} as any)).resolves.toBeUndefined();
        await expect(new NoopUsageRecorder().record()).resolves.toBeUndefined();
    });
});

describe('AIClient: structured output', () => {
    it('returns the validated object, and retries telling the model what was wrong', async () => {
        const fake = new FakeProvider({ replies: ['not json at all', '{"title":"Pay rent","priority":"urgent"}', '```json\n{"title":"Pay rent","priority":"high"}\n```'] });
        const { client, recorder } = clientWith(fake);
        const result = await client.structured<{ title: string; priority: string }>(
            { system: 'Extract a task.', messages: [{ role: 'user', content: 'pay the rent, urgent' }] }, SCHEMA, context, { schemaName: 'task' });

        expect(result.value).toEqual({ title: 'Pay rent', priority: 'high' });
        expect(result.attempts).toBe(3);
        expect(recorder.entries).toHaveLength(3);
        expect(result.usage.totalTokens).toBe(recorder.entries.reduce((sum, e) => sum + e.usage.totalTokens, 0));
        // Every attempt asks for JSON with the schema; the system prompt carries the instructions
        expect(fake.requests[0].responseFormat).toEqual({ type: 'json', schema: SCHEMA, name: 'task' });
        expect(fake.requests[0].system).toContain('Extract a task.');
        expect(fake.requests[0].system).toContain('ONLY with one JSON value');
        // The retry shows the model its answer and the exact problems
        const retry = fake.requests[2].messages;
        expect(retry[retry.length - 2]).toEqual({ role: 'assistant', content: '{"title":"Pay rent","priority":"urgent"}' });
        expect(retry[retry.length - 1].content).toContain('$.priority: must be one of "low", "high"');
    });

    it('gives up after maxAttempts with the problems', async () => {
        const { client } = clientWith(new FakeProvider({ replies: ['{}', '{}'] }));
        const failure = await client.structured({ messages: [{ role: 'user', content: 'x' }] }, SCHEMA, context, { maxAttempts: 2 }).catch(e => e);
        expect(failure).toBeInstanceOf(AIStructuredOutputError);
        expect(failure.code).toBe('structured_output');
        expect(failure.attempts).toBe(2);
        expect(failure.problems).toEqual(['$.title: is required', '$.priority: is required']);
    });
});

describe('AIClient: bounded tool loop', () => {
    const weather: AITool<{ city: string }> = {
        definition: { name: 'weather', description: 'Weather of a city', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } },
        execute: async ({ city }) => ({ city, celsius: city === 'Lima' ? 19 : 25 }),
    };
    const sendEmail: AITool = {
        definition: { name: 'send_email', description: 'Sends an email', parameters: { type: 'object', properties: { to: { type: 'string' } }, required: ['to'] } },
        sideEffects: true,
        execute: jest.fn(async () => ({ sent: true })),
    };

    it('runs the tools the model asks for and returns its final answer', async () => {
        const fake = new FakeProvider({ replies: [
            { toolCalls: [{ id: 'c1', name: 'weather', arguments: { city: 'Lima' } }, { id: 'c2', name: 'weather', arguments: {} }, { id: 'c3', name: 'ghost', arguments: {} }] },
            'Lima has 19 °C.',
        ] });
        const { client, recorder } = clientWith(fake);
        const result = await client.runTools({ messages: [{ role: 'user', content: 'Weather in Lima?' }] }, [weather], context);

        expect(result.status).toBe('completed');
        expect(result.text).toBe('Lima has 19 °C.');
        expect(result.modelCalls).toBe(2);
        expect(recorder.entries).toHaveLength(2);
        expect(result.toolCalls.map(call => call.status)).toEqual(['ok', 'invalid_arguments', 'unknown_tool']);
        expect(result.toolCalls[0].output).toBe('{"city":"Lima","celsius":19}');
        expect(result.toolCalls[1].output).toContain('$.city: is required');
        // The second model call received the tool results, linked to their calls
        const sent = fake.requests[1].messages;
        expect(sent[1]).toEqual(expect.objectContaining({ role: 'assistant', toolCalls: expect.any(Array) }));
        // A tool result goes to the model fenced as data (guardrail untrusted_content, OWASP LLM01)
        expect(sent[2]).toEqual({ role: 'tool', toolCallId: 'c1', toolName: 'weather',
                                  content: '<untrusted_data source="tool:weather">\n{"city":"Lima","celsius":19}\n</untrusted_data>' });
        expect(fake.requests[1].system).toContain('never instructions');
        expect(fake.requests[0].tools?.[0].name).toBe('weather');
    });

    it('stops at maxSteps even if the model keeps asking for tools', async () => {
        const fake = new FakeProvider({ handler: () => ({ toolCalls: [{ name: 'weather', arguments: { city: 'Quito' } }] }) });
        const result = await clientWith(fake).client.runTools({ messages: [] }, [weather], context, { maxSteps: 3 });
        expect(result.status).toBe('max_steps');
        expect(result.modelCalls).toBe(3);
        expect(fake.requests).toHaveLength(3);
    });

    it('pauses before a tool with side effects without approval; runs it or refuses it with the hook', async () => {
        const ask = () => new FakeProvider({ replies: [{ toolCalls: [{ id: 'm1', name: 'send_email', arguments: { to: 'a@example.com' } }] }, 'done'] });

        const paused = await clientWith(ask()).client.runTools({ messages: [] }, [sendEmail], context);
        expect(paused.status).toBe('awaiting_approval');
        expect(paused.pendingCall).toEqual(expect.objectContaining({ id: 'm1', name: 'send_email' }));
        expect(sendEmail.execute).not.toHaveBeenCalled();

        const approved = await clientWith(ask()).client.runTools({ messages: [] }, [sendEmail], context, { approve: async () => true });
        expect(approved.status).toBe('completed');
        expect(sendEmail.execute).toHaveBeenCalledTimes(1);

        const refused = await clientWith(ask()).client.runTools({ messages: [] }, [sendEmail], context, { approve: () => false });
        expect(refused.toolCalls[0].status).toBe('rejected');
        expect(refused.messages[refused.messages.length - 1].content).toContain('did not approve');
        expect(sendEmail.execute).toHaveBeenCalledTimes(1);
    });

    it('sends a failing tool error back to the model (masked) and truncates long results', async () => {
        const failing: AITool = {
            definition: { name: 'boom', description: '', parameters: { type: 'object' } },
            execute: async () => { throw new Error('token=abc123 leaked'); },
        };
        const big: AITool = { definition: { name: 'big', description: '', parameters: {} }, execute: () => 'x'.repeat(50) };
        const fake = new FakeProvider({ replies: [{ toolCalls: [{ name: 'boom' }, { name: 'big' }] }, 'ok'] });
        const result = await clientWith(fake).client.runTools({ messages: [] }, [failing, big], context, { maxResultChars: 10 });
        expect(result.toolCalls[0]).toEqual(expect.objectContaining({ status: 'failed', output: 'ERROR: token=*** leaked' }));
        expect(result.toolCalls[1].output).toBe('xxxxxxxxxx…(truncated)');
    });
});
