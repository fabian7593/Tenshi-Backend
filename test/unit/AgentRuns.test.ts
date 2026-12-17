import ConfigManager, { normalizeAIConfig, pausePercent } from '@TenshiJS/config/ConfigManager';
import { AIClient } from '@TenshiJS/ai/AIClient';
import { AIError } from '@TenshiJS/ai/AIErrors';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { AITool, runToolLoop, toolCallKey } from '@TenshiJS/ai/tools/ToolLoop';
import { agentRunDefinition, registerAgentRun, registeredAgentRuns, unregisterAgentRun } from '@TenshiJS/ai/agents/AgentRuns';
import { RunBudgetPauseError, runBudgetOf, trackRunBudget, untrackRunBudget } from '@TenshiJS/ai/agents/RunBudget';
import { failMessage, pauseActions, pauseMessage } from '@TenshiJS/ai/agents/RunMessages';
import { RUN_ERROR_CODES, runErrorCode, RunPausedError, RunReplayError } from '@TenshiJS/ai/agents/RunErrors';
import { isRetryableRunError } from '@TenshiJS/ai/agents/AgentRunExecutor';
import { parseDetail } from '@TenshiJS/ai/agents/AgentRunService';
import { stepOfRow } from '@TenshiJS/ai/agents/RunRepository';
import { partialOf } from '@TenshiJS/ai/agents/RunLifecycle';
import { crossesPausePercent, pausePercentOf, runBudgetCheck, usedPercentAfter, PAUSE_AT_PERCENT_METRIC } from '@TenshiJS/credits/CreditBudget';
import { ReservationState } from '@TenshiJS/credits/CreditService';
import { userOwner } from '@TenshiJS/credits/CreditOwner';
import { buildSnapshot, PlanCatalog, setPlanCatalogForTests } from '@TenshiJS/billing/PlanCatalog';
import { draftVerifyRefineRun } from '@TenshiJS/builtin/ai/agents/DraftVerifyRefine';
import { AIRunService } from '@TenshiJS/builtin/ai/services/AIRunService';
import { AiRun } from '@TenshiJS/ai/entities/AiRun';

/*
    F1 without a database: the tool loop that goes on from its state, the registry of the agent runs,
    the arithmetic of the pause at N % of the credits (exactly at 1, 50, 90 and 100 %, and by plan),
    the messages of the pauses and the small helpers of the worker.
*/

const config = ConfigManager.getInstance().getConfig();

describe('the tool loop goes on from its state', () => {
    const counter = { definition: { name: 'count', description: 'd', parameters: { type: 'object' } }, execute: jest.fn(() => 'counted') } as AITool;

    it('reports its state after every model call and tool, and goes on from it without calling the model again', async () => {
        const fake = new FakeProvider({ replies: [{ toolCalls: [{ id: 'a', name: 'count' }, { id: 'b', name: 'count' }] }, 'finished'] });
        const client = new AIClient(fake, { profile: 'default' });
        const states: any[] = [];
        const context = { purpose: 'p', runId: 'r', stepKey: 'r:3' };
        let calls = 0;
        // The second progress (after the tool "a") is the last thing saved: the loop stops there
        const stopped = await runToolLoop(next => client.chat(next, context), { messages: [{ role: 'user', content: 'go' }] }, [counter], context, {
            onProgress: (state) => { states.push(JSON.parse(JSON.stringify(state))); if (++calls === 2) throw new Error('stop'); },
        }).catch(e => e);
        expect(stopped.message).toBe('stop');
        expect(states[1].pending.map((call: any) => call.id)).toEqual(['b']);
        expect((counter.execute as jest.Mock).mock.calls[0][1].idempotencyKey).toBe('r:3:a');

        const result = await runToolLoop(next => client.chat(next, context), { messages: [] }, [counter], context, { state: states[1] });
        expect(result.status).toBe('completed');
        expect(result.text).toBe('finished');
        expect(result.toolCalls.map(record => record.call.id)).toEqual(['a', 'b']);
        expect(fake.requests).toHaveLength(2);
        expect(counter.execute).toHaveBeenCalledTimes(2);
        expect(toolCallKey({ purpose: 'p' }, { id: 'x', name: 'n', arguments: {} })).toBeNull();
    });

    it('3.1.25: an answer without a word and without a tool is asked again once, and only once', async () => {
        const context = { purpose: 'p' };
        const ask = async (replies: any[], options = {}) => {
            const fake = new FakeProvider({ replies });
            const client = new AIClient(fake, { profile: 'default' });
            const result = await runToolLoop(next => client.chat(next, context), { messages: [{ role: 'user', content: 'how many?' }] }, [counter], context, options);
            return { result, requests: fake.requests };
        };
        const second = await ask(['  ', { toolCalls: [{ id: 'c', name: 'count' }] }, 'There are 8']);
        expect(second.result).toMatchObject({ status: 'completed', text: 'There are 8', modelCalls: 3 });
        expect(String(second.requests[1].messages.at(-1)?.content)).toContain('Your answer came empty');

        const never = await ask(['', '', 'too late']);
        expect(never.result).toMatchObject({ status: 'completed', text: '', modelCalls: 2 });
        // The steps of the loop are a limit for this too
        expect((await ask(['', 'x'], { maxSteps: 1 })).result).toMatchObject({ text: '', modelCalls: 1 });
    });
});

describe('the registry of the agent runs', () => {
    afterEach(() => unregisterAgentRun('sample-test'));

    it('registers runs with a valid name and the two functions', () => {
        registerAgentRun({ name: 'sample-test', readInput: (body) => body, run: async () => 'out' });
        expect(agentRunDefinition('sample-test')).not.toBeNull();
        expect(registeredAgentRuns()).toContain('sample-test');
        expect(agentRunDefinition('nope')).toBeNull();
        expect(() => registerAgentRun({ name: 'Bad Name', readInput: (b) => b, run: async () => '' })).toThrow('lowercase letters');
        expect(() => registerAgentRun(null as any)).toThrow('lowercase letters');
        expect(() => registerAgentRun({ name: 'sample-test', readInput: null as any, run: async () => '' })).toThrow('needs readInput() and run()');
    });

    it('the partial result is the one of the definition, else the last answer of an agent', () => {
        const steps: any[] = [
            { kind: 'agent', status: 'ok', output: { text: 'first' } }, { kind: 'verifier', status: 'rejected', output: {} },
            { kind: 'agent', status: 'failed', output: null },
        ];
        expect(partialOf('not-registered', steps)).toBe('first');
        registerAgentRun({ name: 'sample-test', readInput: (b) => b, run: async () => '', partial: (all) => `${all.length} steps` });
        expect(partialOf('sample-test', steps)).toBe('3 steps');
    });

    it('the sample run reads its input with the checks of the module', () => {
        expect(draftVerifyRefineRun.readInput({ text: ' a text ', max_words: 20 })).toEqual({ text: 'a text', maxWords: 20, keywords: [], useCritic: false });
        expect(draftVerifyRefineRun.describeInput!({ text: 'a text', maxWords: 20, keywords: [], useCritic: false })).toBe('a text');
        expect(() => draftVerifyRefineRun.readInput({})).toThrow('"text" is required');
    });
});

describe('the pause at N % of the credits (the arithmetic)', () => {
    // A period with 1000 credits of the plan: nothing used yet
    const fresh = (amount: number): Pick<ReservationState, 'balance' | 'reserved' | 'amount'> => ({ balance: 1000, reserved: 0, amount });

    it.each([1, 50, 90, 100])('at %i %% the call that lands exactly on it passes, one credit more pauses', (percent) => {
        const exact = percent * 10;
        expect(crossesPausePercent(fresh(exact), 0, percent)).toBe(false);
        expect(crossesPausePercent(fresh(exact + 1), 0, percent)).toBe(true);
        expect(usedPercentAfter(fresh(exact), 0)).toBe(percent);
    });

    it('counts what the period consumed, what other calls hold and the packs (the budget is spent + balance)', () => {
        // 400 consumed, 600 left: a call of 500 lands on 90 % exactly
        expect(crossesPausePercent({ balance: 600, reserved: 0, amount: 500 }, 400, 90)).toBe(false);
        expect(crossesPausePercent({ balance: 600, reserved: 0, amount: 501 }, 400, 90)).toBe(true);
        // Another call holds 100 now
        expect(crossesPausePercent({ balance: 600, reserved: 100, amount: 401 }, 400, 90)).toBe(true);
        // 900 of the plan used: paused... until a pack of 1000 is bought (the budget becomes 2000)
        expect(crossesPausePercent({ balance: 100, reserved: 0, amount: 1 }, 900, 90)).toBe(true);
        expect(crossesPausePercent({ balance: 1100, reserved: 0, amount: 100 }, 900, 90)).toBe(false);
        // No credits at all: the reservation itself answers "insufficient credits"
        expect(crossesPausePercent({ balance: 0, reserved: 0, amount: 5 }, 0, 90)).toBe(false);
        expect(usedPercentAfter({ balance: 0, reserved: 0, amount: 5 }, 0)).toBe(100);
        // At 100 % it pauses exactly when the call would not fit in what is available
        expect(crossesPausePercent({ balance: 600, reserved: 100, amount: 500 }, 400, 100)).toBe(false);
        expect(crossesPausePercent({ balance: 600, reserved: 100, amount: 501 }, 400, 100)).toBe(true);
    });

    it('AI.CREDITS.PAUSE_AT_PERCENT is 1 to 100 (90 by default)', () => {
        expect(normalizeAIConfig({}).CREDITS.PAUSE_AT_PERCENT).toBe(90);
        expect(normalizeAIConfig({ CREDITS: { PAUSE_AT_PERCENT: 50 } }).CREDITS.PAUSE_AT_PERCENT).toBe(50);
        for (const wrong of [0, 101, 50.5, 'x', null]) expect(pausePercent(wrong)).toBe(90);
        expect(pausePercent(1)).toBe(1);
        expect(pausePercent(100)).toBe(100);
        expect(normalizeAIConfig({}).AGENTS).toEqual(expect.objectContaining({ STUCK_MINUTES: 30, EVENTS_POLL_MS: 500, EVENTS_MAX_SECONDS: 300 }));
        expect(normalizeAIConfig({ AGENTS: { EVENTS_POLL_MS: 1 } }).AGENTS.EVENTS_POLL_MS).toBe(50);
    });
});

describe('the percent of a plan and the check of the reservations', () => {
    const plans = [
        { id: 1, code: 'free', name: 'Free', is_public: 1, is_default: 1, sort_order: 0, status: 'active' },
        { id: 2, code: 'pro', name: 'Pro', is_public: 1, is_default: 0, sort_order: 1, status: 'active' },
        { id: 3, code: 'team', name: 'Team', is_public: 1, is_default: 0, sort_order: 2, status: 'active' },
    ];
    const limits = [{ plan_id: 2, metric: PAUSE_AT_PERCENT_METRIC, limit_value: 50 }, { plan_id: 3, metric: PAUSE_AT_PERCENT_METRIC, limit_value: 0 }];
    const subscriptions = (planCode: string | null) => ({ currentOf: async () => (planCode ? { plan_code: planCode } : null) }) as any;

    beforeAll(() => setPlanCatalogForTests(new PlanCatalog(async () => buildSnapshot(plans, [], limits, [], []))));
    afterAll(() => setPlanCatalogForTests(null));
    afterEach(() => { config.AI.CREDITS.PAUSE_AT_PERCENT = 90; untrackRunBudget('run-1'); });

    it('a plan with its own percent (plan_limits) wins over AI.CREDITS.PAUSE_AT_PERCENT; a broken value falls back', async () => {
        const owner = userOwner('u-1');
        expect(await pausePercentOf(owner, subscriptions('pro'))).toBe(50);
        expect(await pausePercentOf(owner, subscriptions('team'))).toBe(90);
        // No subscription: the default plan (free, without a percent of its own)
        config.AI.CREDITS.PAUSE_AT_PERCENT = 75;
        expect(await pausePercentOf(owner, subscriptions(null))).toBe(75);
        // A plan that no longer exists: the default plan
        expect(await pausePercentOf(owner, subscriptions('gone'))).toBe(75);
    });

    it('checks only the calls of a run that works in this process, before the owner chose to go on', async () => {
        const repository = { spentInPeriod: jest.fn(async () => 0) } as any;
        const check = runBudgetCheck(repository, subscriptions(null));
        const state: ReservationState = { owner: userOwner(`budget-${Date.now()}`), walletId: 1, balance: 100, reserved: 0, available: 100, amount: 95, purpose: 'agent:a', runId: 'run-1', userId: null };
        // Not a run that works here (no rule): nothing is checked
        await expect(check(state)).resolves.toBeUndefined();
        await expect(check({ ...state, runId: null })).resolves.toBeUndefined();
        expect(repository.spentInPeriod).not.toHaveBeenCalled();

        trackRunBudget('run-1', { override: false });
        expect(runBudgetOf('run-1')).toEqual({ override: false });
        const pause = await Promise.resolve(check(state)).catch((e: unknown) => e);
        expect(pause).toBeInstanceOf(RunBudgetPauseError);
        expect(pause).toBeInstanceOf(RunPausedError);
        expect(pause).toEqual(expect.objectContaining({ reason: 'budget', percent: 90, usedPercent: 95, available: 100,
                                                        detail: { percent: 90, used_percent: 95, available: 100 } }));
        await expect(check({ ...state, amount: 90 })).resolves.toBeUndefined();
        trackRunBudget('run-1', { override: true });
        await expect(check(state)).resolves.toBeUndefined();
        expect(runBudgetOf(null)).toBeNull();
    });
});

describe('the events of a run (GET /ai/runs/:id/events)', () => {
    const viewer = { userId: 'u', isAdmin: false };
    const step = (index: number, status: string, summary: string = 's') => ({ index, agent: `a${index}`, kind: 'agent', round: 1, status, summary, input: null,
        output: null, toolCalls: [], usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }, credits: 0, provider: null, model: null, durationMs: 0 });
    const stored = (status: string, steps: any[], extra: Record<string, unknown> = {}) => ({ run: Object.assign(new AiRun(), { id: 'r', status, ...extra }), steps });
    function sink() {
        const events: Array<{ event: string; id?: string; data?: any }> = [];
        let closed = false;
        return { events, leave: () => { closed = true; }, sink: {
            send: (event: any, data: unknown, id?: string) => { events.push({ event, id, data }); },
            comment: () => { events.push({ event: 'comment' }); },
            closed: () => closed,
        } };
    }
    const saved = { poll: config.AI.AGENTS.EVENTS_POLL_MS, max: config.AI.AGENTS.EVENTS_MAX_SECONDS };
    beforeEach(() => { config.AI.AGENTS.EVENTS_POLL_MS = 1; });
    afterEach(() => { config.AI.AGENTS.EVENTS_POLL_MS = saved.poll; config.AI.AGENTS.EVENTS_MAX_SECONDS = saved.max; });

    it('sends each step once (again when it changes) after the ones already seen, then the end', async () => {
        const states = [
            stored('running', [step(0, 'ok'), step(1, 'running', 'call 1')]),
            stored('running', [step(0, 'ok'), step(1, 'running', 'call 1')]),
            stored('running', [step(0, 'ok'), step(1, 'ok'), step(2, 'ok')]),
            stored('completed', [step(0, 'ok'), step(1, 'ok'), step(2, 'ok')], { output: 'done' }),
        ];
        const service = { find: jest.fn(async () => states.shift()) } as any;
        const out = sink();
        await new AIRunService(service).follow(viewer, 'r', 0, out.sink);
        expect(out.events.map(e => `${e.event}:${e.id ?? ''}:${e.data?.status ?? ''}`)).toEqual(['step:1:running', 'step:1:ok', 'step:2:ok', 'done::completed']);
        expect(out.events[3].data.output).toBe('done');
    });

    it('a pause or a failure ends the stream; a run that is gone is an error; the client that leaves stops it; it ends at EVENTS_MAX_SECONDS', async () => {
        const once = (value: any) => ({ find: jest.fn(async () => value) }) as any;
        const paused = sink();
        await new AIRunService(once(stored('paused', [], { pause_reason: 'user', pause_detail: '{"question":"Who?"}' }))).follow(viewer, 'r', -1, paused.sink);
        expect(paused.events).toEqual([{ event: 'pause', id: undefined, data: expect.objectContaining({ pause: expect.objectContaining({ reason: 'user' }) }) }]);
        const failed = sink();
        await new AIRunService(once(stored('failed', [], { error_message: 'the job ended: GET /me/credits/packs', error_code: 'interrupted' }))).follow(viewer, 'r', -1, failed.sink);
        expect(failed.events[0]).toEqual(expect.objectContaining({ event: 'error', data: expect.objectContaining({ message: 'It was interrupted before it ended. Try again.' }) }));
        // What the error said stays in the server: no route, no job
        expect(JSON.stringify(failed.events)).not.toContain('/me/credits');
        const gone = sink();
        await new AIRunService({ find: jest.fn(async () => { throw new Error('Run not found'); }) } as any).follow(viewer, 'r', -1, gone.sink);
        expect(gone.events).toEqual([{ event: 'error', id: undefined, data: { message: 'Run not found' } }]);

        const left = sink();
        const leaving = { find: jest.fn(async () => { left.leave(); return stored('running', []); }) } as any;
        await new AIRunService(leaving).follow(viewer, 'r', -1, left.sink);
        expect(leaving.find).toHaveBeenCalledTimes(1);

        config.AI.AGENTS.EVENTS_MAX_SECONDS = 0.05;
        const quiet = sink();
        await new AIRunService(once(stored('queued', []))).follow(viewer, 'r', -1, quiet.sink, 0);
        // Nothing happened: only comments that keep the stream open, until the time is over
        expect(quiet.events.length).toBeGreaterThan(0);
        expect(quiet.events.every(e => e.event === 'comment')).toBe(true);
    });
});

describe('what the user reads and the helpers of the worker', () => {
    it('the messages of the pauses come from messages.json with their values', () => {
        expect(pauseMessage('budget', { percent: 90 })).toBe('We stopped because you reached 90% of your credits. Shall we continue or close here?');
        expect(pauseMessage('budget', { credits: 'none' })).toContain('ran out');
        expect(pauseMessage('approval', { tool: 'issue_refund' })).toContain('"issue_refund"');
        expect(pauseMessage('user', { question: 'Which one?' })).toContain('Which one?');
        expect(pauseMessage('stalled', { minutes: 30 })).toContain('30 minutes');
        expect(pauseMessage('limit', { limit: 'rounds' })).toContain('review rounds');
        expect(pauseMessage('limit', { limit: 'tool_steps' })).toContain('tool calls');
        expect(pauseMessage('limit', {})).toContain('limit of steps');
        expect(pauseMessage('limit', { limit: 'pages' })).toContain('limit of pages');
        for (const code of RUN_ERROR_CODES) expect(failMessage(code)).not.toContain('runs.failed');
        expect(failMessage('interrupted', 'es')).toBe('Se interrumpió antes de terminar. Inténtalo de nuevo.');
        expect(failMessage('something else')).toBe(failMessage('unexpected'));
        expect(failMessage(null)).toBe(failMessage('unexpected'));
        expect(pauseActions('approval').map(a => a.body)).toEqual([{ approve: true }, { approve: false }, null]);
        expect(pauseActions('user')[0].body).toEqual({ answer: '...' });
        expect(pauseActions('budget').map(a => a.action)).toEqual(['continue', 'close']);
    });

    it('the code of what stopped a run', () => {
        expect(runErrorCode(new AIError('unavailable', 'down'))).toBe('ai_unavailable');
        expect(runErrorCode(new AIError('model_blocked', 'no'))).toBe('model_not_available');
        expect(runErrorCode(new AIError('guardrail', 'no'))).toBe('guardrail');
        expect(runErrorCode(new RunReplayError(1, 'one', 'two'))).toBe('changed');
        expect(runErrorCode(new Error('bug'))).toBe('unexpected');
        expect(runErrorCode(null)).toBe('unexpected');
    });

    it('a provider that is down or limiting is tried again; anything else fails the run', () => {
        expect(isRetryableRunError(new AIError('unavailable', 'down'))).toBe(true);
        expect(isRetryableRunError(new AIError('bad_request', 'no', { retryable: true }))).toBe(true);
        expect(isRetryableRunError(new AIError('structured_output', 'no'))).toBe(false);
        expect(isRetryableRunError(new Error('bug'))).toBe(false);
        expect(parseDetail('{"step":2}')).toEqual({ step: 2 });
        for (const broken of [null, '', 'not json', '[1]', 'null']) expect(parseDetail(broken)).toEqual({});
        expect(stepOfRow({ step_index: '1', agent: 'a', kind: 'agent', round: '1', status: 'ok', summary: null, input: null, output: 'not json',
                           tool_calls: null, input_tokens: '2', output_tokens: '3', credits: null, provider: null, model: null, duration_ms: null }))
            .toEqual(expect.objectContaining({ index: 1, output: null, toolCalls: [], summary: '', credits: 0, durationMs: 0, usage: expect.objectContaining({ totalTokens: 5 }) }));
    });
});
