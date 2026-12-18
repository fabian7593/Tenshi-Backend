import ConfigManager from '@TenshiJS/config/ConfigManager';
import { AICreditsError, AIError, AILimitError, AIStructuredOutputError } from '@TenshiJS/ai/AIErrors';
import { VectorValidationError } from '@TenshiJS/persistance/Vector/VectorSupport';
import { routeRateLimit, resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import HttpAction from '@TenshiJS/helpers/HttpAction';
import { readAgentRunInput, readChatInput, readContinueInput, readEmbedInput, readRegenerateInput, readRunStartInput, requiredText } from '@TenshiJS/builtin/ai/dtos/AIRequestDTO';
import { usageToResponse, runRowToResponse, runToResponse, stepToResponse } from '@TenshiJS/builtin/ai/dtos/AIResponseDTO';
import { AgentRunError } from '@TenshiJS/ai/agents/AgentRunService';
import { AiRun } from '@TenshiJS/ai/entities/AiRun';
import { AIRequestError } from '@TenshiJS/builtin/ai/utils/AIRequestError';
import { answerRuleErrorOrGeneral } from '@TenshiJS/errors/answerRuleError';
import { AI_RULES } from '@TenshiJS/builtin/ai/utils/AIErrorRules';
import { fakeRequest, fakeResponse } from '../support/http';

const ai = ConfigManager.getInstance().getConfig().AI;

describe('AI module: reading the bodies', () => {
    it('reads the chat input (trimmed, sized, optional conversation and stream)', () => {
        expect(readChatInput({ message: '  hola ', conversation_id: 'c-1', stream: true, role: 'system' }, ai))
            .toEqual({ message: 'hola', task: null, conversationId: 'c-1', stream: true, tier: 'standard', model: null, use: { sources: null, general: null, web: null, app: null }, knowledge: null, webCredits: 0, regenerate: false, newId: null, once: true });
        expect(readChatInput({ message: 'x', stream: 'yes' }, ai)).toEqual({ message: 'x', task: null, conversationId: null, stream: false, tier: 'standard', model: null, use: { sources: null, general: null, web: null, app: null }, knowledge: null, webCredits: 0, regenerate: false, newId: null, once: true });
        expect(readChatInput({ message: 'x', sources: true, general: false }, ai).use).toEqual({ sources: true, general: false, web: null, app: null });
        expect(() => readChatInput({}, ai)).toThrow('"message" is required');
        expect(() => readChatInput({ message: 5 }, ai)).toThrow(AIRequestError);
        expect(() => readChatInput({ message: 'x'.repeat(ai.LIMITS.MAX_INPUT_CHARS + 1) }, ai)).toThrow('longer than');
        expect(() => readChatInput({ message: 'x', conversation_id: 7 }, ai)).toThrow('"conversation_id" must be a text');
    });

    it('3.1.15: reads "Another answer": no message, the conversation of the route, the same options as the chat', () => {
        expect(readRegenerateInput({ stream: true, tier: 'advanced', message: 'ignored' }, 'c-1', ai))
            .toEqual({ message: '', conversationId: 'c-1', stream: true, tier: 'advanced', model: null, use: { sources: null, general: null, web: null, app: null }, knowledge: null, webCredits: 0, regenerate: true });
        expect(readRegenerateInput(undefined, 'c-2', ai)).toEqual({ message: '', conversationId: 'c-2', stream: false, tier: 'standard', model: null, use: { sources: null, general: null, web: null, app: null }, knowledge: null, webCredits: 0, regenerate: true });
        expect(() => readRegenerateInput({ tier: 'best' }, 'c-1', ai)).toThrow(AIRequestError);
        expect(() => readRegenerateInput({ sources: 'yes' }, 'c-1', ai)).toThrow('"sources" must be true or false');
    });

    it('reads embeddings, documents, questions and agent runs with their limits', () => {
        expect(readEmbedInput({ texts: [' a ', 'b'] }, ai)).toEqual({ texts: ['a', 'b'] });
        expect(() => readEmbedInput({ texts: [] }, ai)).toThrow('"texts" is required');
        expect(() => readEmbedInput({ texts: ['a', ''] }, ai)).toThrow('"1" is required');
        expect(() => readEmbedInput({ texts: Array(ai.LIMITS.MAX_EMBED_TEXTS + 1).fill('a') }, ai)).toThrow('MAX_EMBED_TEXTS');

        expect(readAgentRunInput({ text: 'Long text', keywords: [' refund '] }, ai)).toEqual({ text: 'Long text', maxWords: 80, keywords: ['refund'], useCritic: false });
        expect(readAgentRunInput({ text: 't', max_words: 30, use_critic: true }, ai)).toEqual(expect.objectContaining({ maxWords: 30, useCritic: true }));
        expect(() => readAgentRunInput({ text: 't', keywords: 'refund' }, ai)).toThrow('"keywords"');
        expect(() => readAgentRunInput({ text: 't', max_words: 5 }, ai)).toThrow('between 10 and 400');
        expect(() => requiredText(null, 'text', 10)).toThrow('"text" is required');
    });

    it('reads the start of a run and the decision of a paused run', () => {
        const agents = { DEFAULT_MAX_CREDITS: 50, MAX_CREDITS: 1000 };
        expect(readRunStartInput({ agent: ' draft-verify-refine ', input: { text: 't' }, conversation_id: 'c-1' }, agents))
            .toEqual({ agent: 'draft-verify-refine', input: { text: 't' }, conversationId: 'c-1', maxCredits: 50, again: false, use: { sources: null, general: null, web: null, app: null } });
        expect(readRunStartInput({ agent: 'a' }, { DEFAULT_MAX_CREDITS: 0, MAX_CREDITS: 1000 })).toEqual({ agent: 'a', input: {}, conversationId: null, maxCredits: null, again: false, use: { sources: null, general: null, web: null, app: null } });
        // 3.1.27: what it may look in; the app is not a choice of a run
        expect(readRunStartInput({ agent: 'a', sources: false, web: true, app: true }, agents).use).toEqual({ sources: false, general: null, web: true, app: null });
        expect(() => readRunStartInput({ agent: 'a', web: 'yes' }, agents)).toThrow('"web" must be true or false');
        // 3.1.22: the cap of the run
        expect(readRunStartInput({ agent: 'a', max_credits: 20 }, agents).maxCredits).toBe(20);
        expect(() => readRunStartInput({ agent: 'a', max_credits: 1001 }, agents)).toThrow('"max_credits" must be a whole number from 1 to 1000');
        expect(() => readRunStartInput({ agent: 'a', max_credits: 2.5 }, agents)).toThrow('"max_credits"');
        expect(readContinueInput({ max_credits: 80 })).toEqual({ maxCredits: 80 });
        expect(() => readRunStartInput({ input: {} }, agents)).toThrow('"agent" is required');
        expect(() => readRunStartInput({ agent: 'a', input: ['x'] }, agents)).toThrow('"input" must be an object');
        expect(() => readRunStartInput({ agent: 'a', input: 'x' }, agents)).toThrow('"input" must be an object');
        expect(readContinueInput({ approve: false, answer: 'yes', other: 1 })).toEqual({ approve: false, answer: 'yes' });
        expect(readContinueInput(undefined)).toEqual({});
        expect(() => readContinueInput({ approve: 'yes' })).toThrow('"approve" must be true or false');
        expect(() => readContinueInput({ answer: 5 })).toThrow('"answer" must be a text');
    });

    it('answers usage, runs and their steps in snake_case (no input of a step, no prompt)', () => {
        expect(usageToResponse({ inputTokens: 1, outputTokens: 2, totalTokens: 3 })).toEqual({ input_tokens: 1, output_tokens: 2, total_tokens: 3 });
        const step = { index: 0, agent: 'a', kind: 'agent' as const, round: 1, status: 'ok' as const, summary: 's', input: 'the secret task prompt',
            output: { text: 'x' }, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, credits: 3, provider: 'fake', model: 'm', durationMs: 1,
            toolCalls: [{ call: { id: 'c', name: 'lookup', arguments: { q: 1 } }, status: 'ok' as const, output: 'r', durationMs: 2 }] };
        expect(stepToResponse(step)).toEqual(expect.objectContaining({ agent: 'a', input_tokens: 1, output_tokens: 1, duration_ms: 1, credits: 3,
            tool_calls: [{ name: 'lookup', status: 'ok', duration_ms: 2 }] }));
        expect(JSON.stringify(stepToResponse(step))).not.toContain('secret task prompt');

        const run = Object.assign(new AiRun(), { id: 'r', name: 'n', status: 'paused', pause_reason: 'budget', pause_detail: '{"percent":90}',
            is_partial: 0, cancel_requested: 0, input_tokens: 1, output_tokens: 2, steps: 1 });
        const answer = runToResponse({ run, steps: [step] });
        expect(answer.pause).toEqual({ reason: 'budget', message: expect.stringContaining('90%'), detail: { percent: 90 },
            actions: [{ action: 'continue', body: null }, { action: 'close', body: null }] });
        expect(answer).toEqual(expect.objectContaining({ is_partial: false, cancel_requested: false, usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 } }));
        expect(answer.steps).toHaveLength(1);
        // Not paused (or a pause without its reason): no pause
        expect(runRowToResponse(Object.assign(new AiRun(), { status: 'completed', pause_reason: null })).pause).toBeNull();
        expect(runRowToResponse(Object.assign(new AiRun(), { status: 'paused', pause_reason: null })).pause).toBeNull();
    });
});

describe('AI module: error answers', () => {
    const answer = async (error: unknown) => {
        const res = fakeResponse();
        await answerRuleErrorOrGeneral(new HttpAction(res), error, AI_RULES, { method: 'aiTest', controller: 'AI_CONTROLLER', userId: 'user-1' });
        return res;
    };

    it('maps each AIError code to its HTTP status, with the message of Tenshi only', async () => {
        const cases: Array<[unknown, number]> = [
            [AIRequestError.invalid('bad field'), 400],
            [AIRequestError.notFound('Run'), 404],
            [new VectorValidationError('bad vector'), 400],
            [new AILimitError('too long'), 400],
            [new AIStructuredOutputError(3, ['$.a: is required'], 'fake'), 422],
            [new AIError('rate_limited', 'slow down', { provider: 'openai' }), 429],
            [new AIError('bad_request', 'refused', { detail: 'secret detail of the provider' }), 502],
            [new AIError('unavailable', 'Ollama is down'), 503],
            [new AIError('config', 'AI.PROVIDERS.OPENAI.API_KEY is empty'), 503],
        ];
        for (const [error, status] of cases) {
            const res = await answer(error);
            expect(res.statusCode).toBe(status);
            expect(JSON.stringify(res.body)).not.toContain('secret detail');
        }
        expect((await answer(AIRequestError.notFound('Run'))).body.info).toBe('Run not found');
        // The requests about runs
        const runCases: Array<[AgentRunError, number]> = [
            [new AgentRunError('not_found', 'Run not found'), 404], [new AgentRunError('invalid', 'bad'), 400],
            [new AgentRunError('unknown_agent', 'no'), 400], [new AgentRunError('not_paused', 'no'), 409], [new AgentRunError('finished', 'no'), 409],
            [new AgentRunError('queue_off', 'no'), 503],
        ];
        for (const [error, status] of runCases) {
            expect((await answer(error)).statusCode).toBe(status);
        }
        const noCredits = await answer(new AgentRunError('no_credits', 'none left', { balance: 5, reserved: 5, available: 0 }));
        expect(noCredits.statusCode).toBe(402);
        expect(noCredits.body.data).toEqual({ reason: 'insufficient_credits', balance: 5, reserved: 5, available: 0 });
        // Every AIError answer carries its stable code as the reason (no provider detail); the provider's 429 is not the quota of the person
        const provider = await answer(new AIError('rate_limited', 'slow down', { provider: 'openai', detail: 'secret detail of the provider' }));
        expect(provider.statusCode).toBe(429);
        expect(provider.body.data).toEqual({ reason: 'provider_rate_limited' });
        expect(JSON.stringify(provider.body)).not.toContain('secret detail');
        const credits = await answer(new AICreditsError('not enough'));
        expect(credits.statusCode).toBe(402);
        expect(credits.body.data).toEqual({ reason: 'insufficient_credits' });
        const unavailable = await answer(new AIError('unavailable', 'Ollama is down', { detail: 'ECONNREFUSED 10.0.0.5' }));
        expect(unavailable.body.data).toEqual({ reason: 'unavailable' });
        expect((await answer(new AILimitError('too long'))).body.data).toEqual({ reason: 'limit' });
        expect((await answer(new AIError('timeout', 'slow'))).body.data).toEqual({ reason: 'timeout' });
        const generic = await answer(new Error('SELECT * FROM users failed'));
        expect(generic.statusCode).toBe(500);
        expect(JSON.stringify(generic.body)).not.toContain('SELECT');
    });
});

describe('route rate limit (per user, separate budget)', () => {
    afterEach(() => resetRateLimitForTests());

    async function call(middleware: any, userId: string | null, ip: string = '203.0.113.7') {
        const req = fakeRequest({ ip, socket: { remoteAddress: ip } as any, headers: {} });
        const res = fakeResponse();
        res.locals.jwtData = userId ? { id: userId, email: 'x@example.com', role: 'CUSTOMER' } : null;
        let passed = false;
        await middleware(req, res, () => { passed = true; });
        return { passed, res };
    }

    it('lets MAX_REQUESTS through per user in the window, then answers 429 with Retry-After', async () => {
        const settings = { ENABLED: true, MAX_REQUESTS: 2, WINDOW_SECONDS: 60 };
        const limit = routeRateLimit('ai-test', () => settings);
        expect((await call(limit, 'u1')).passed).toBe(true);
        expect((await call(limit, 'u1')).passed).toBe(true);
        const third = await call(limit, 'u1');
        expect(third.passed).toBe(false);
        expect(third.res.statusCode).toBe(429);
        expect((third.res as any).headers['retry-after']).toBeDefined();
        // Another user (same IP) has its own budget; without JWT the IP is the key
        expect((await call(limit, 'u2')).passed).toBe(true);
        expect((await call(limit, null)).passed).toBe(true);
        // Disabled: everything passes (read on every request)
        settings.ENABLED = false;
        expect((await call(limit, 'u1')).passed).toBe(true);
    });
});
