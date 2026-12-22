import fs from 'fs';
import path from 'path';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { AIClient } from '@TenshiJS/ai/AIClient';
import { AICreditsError, AIError } from '@TenshiJS/ai/AIErrors';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { OpenAICompatibleProvider } from '@TenshiJS/ai/providers/OpenAICompatibleProvider';
import { usageOf } from '@TenshiJS/ai/AITypes';
import { MemoryUsageRecorder } from '@TenshiJS/ai/usage/UsageRecorder';
import { AICallEstimate, AICallOutcome, worstCaseInputTokens, IAICreditMeter, useCreditMeter } from '@TenshiJS/ai/usage/CreditMeter';
import { creditsOf, refundShare, takePlan } from '@TenshiJS/credits/CreditMath';
import { CreditError } from '@TenshiJS/credits/CreditErrors';
import { creditOwnerOf, organizationOwner, ownerOfPayment, ownerOfPeriod, userOwner } from '@TenshiJS/credits/CreditOwner';
import { CreditService, creditService } from '@TenshiJS/credits/CreditService';
import { DatabaseCreditMeter } from '@TenshiJS/credits/DatabaseCreditMeter';
import { OPEN_ACCESS } from '@TenshiJS/ai/AITiers';
import { hasCredits, requireCredits } from '@TenshiJS/credits/RequireCredits';
import { packOfPayment } from '@TenshiJS/credits/CreditPurchases';
import { seedCreditRates } from '@TenshiJS/credits/CreditSeeder';
import { paymentPurposeHandler } from '@TenshiJS/payments/PaymentPurposes';
import { PaymentError } from '@TenshiJS/payments/PaymentErrors';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { runWithTenant, withoutTenant } from '@TenshiJS/tenancy/TenantContext';
import HttpAction from '@TenshiJS/helpers/HttpAction';
import GenericValidation from '@TenshiJS/generics/Validation/GenericValidation';
import RequestHandlerBuilder from '@TenshiJS/generics/RequestHandler/RequestHandlerBuilder';
import { Payment } from '@TenshiJS/entity/Payment';
import { creditsModule } from '@TenshiJS/builtin/credits/CreditsModule';
import { autoPayService } from '@TenshiJS/credits/AutoPay';
import CreditRoutes from '@TenshiJS/builtin/credits/routers/CreditRoutes';
import { parseAdjustBody, parsePackBody, parseRateBody, rowIdOf, walletOwnerOf } from '@TenshiJS/builtin/credits/validations/CreditValidations';
import { answerRuleErrorOrGeneral } from '@TenshiJS/errors/answerRuleError';
import { CREDIT_RULES } from '@TenshiJS/builtin/credits/utils/CreditErrorRules';
import { AI_RULES } from '@TenshiJS/builtin/ai/utils/AIErrorRules';
import { fakeRequest, fakeResponse, withLocals } from '../support/http';

/*
    B2 without a database: the arithmetic of the credits, the bodies of the routes, whose wallet a
    call uses, the meter around every AI call (hold, settle, release, not enough), requireCredits,
    the answers of the errors, and that the ledger has no route nor SQL that edits or deletes a row.
*/

const config = ConfigManager.getInstance().getConfig();
const ROOT = path.resolve(__dirname, '../..');
const RATE = { inputPerMillion: 1000, outputPerMillion: 4000, cachedInputPerMillion: null };

// The repositories try their connection when they are built (the port of the unit tests refuses it at once)
afterAll(() => new Promise(resolve => setTimeout(resolve, 300)));

afterEach(() => {
    jest.restoreAllMocks();
    config.MODULES.credits = false;
    setTenancyModeForTests(null);
    useCreditMeter(null);
});

describe('The arithmetic of the credits', () => {
    it('charges the tokens at the rate of the model, rounded up; the cached input has its own rate', () => {
        expect(creditsOf(RATE, { inputTokens: 1000, outputTokens: 250 })).toBe(2);
        expect(creditsOf(RATE, { inputTokens: 1, outputTokens: 0 })).toBe(1);
        expect(creditsOf(RATE, { inputTokens: 0, outputTokens: 0 })).toBe(0);
        expect(creditsOf({ ...RATE, cachedInputPerMillion: 0 }, { inputTokens: 3000, outputTokens: 0, cachedInputTokens: 2000 })).toBe(1);
        // Without a cached rate, the cached input costs as input; never more cached than input
        expect(creditsOf(RATE, { inputTokens: 3000, outputTokens: 0, cachedInputTokens: 9000 })).toBe(3);
        // Beyond the safe range of a number the product is still exact
        expect(creditsOf({ inputPerMillion: 9_000_000_000, outputPerMillion: 0, cachedInputPerMillion: null }, { inputTokens: 2_000_000, outputTokens: 0 })).toBe(18_000_000_000);
    });

    it('a refund takes back the share of the pack, rounded up (a full refund takes it all)', () => {
        expect(refundShare(1000, 700, 700)).toBe(1000);
        expect(refundShare(1000, 700, 350)).toBe(500);
        expect(refundShare(1000, 700, 1)).toBe(2);
    });

    it('takes the credits from the lots in order, only what is needed', () => {
        const lots = [{ id: 1, remaining: 30 }, { id: 2, remaining: 50 }, { id: 3, remaining: 100 }];
        expect(takePlan(lots, 60)).toEqual([{ id: 1, take: 30 }, { id: 2, take: 30 }]);
        expect(takePlan(lots, 30)).toEqual([{ id: 1, take: 30 }]);
        expect(takePlan(lots, 500)).toEqual([{ id: 1, take: 30 }, { id: 2, take: 50 }, { id: 3, take: 100 }]);
    });

    it('3.1.2: holds the worst case of the input, one token per byte of UTF-8 plus the frame (any language)', () => {
        expect(worstCaseInputTokens([], 0)).toBe(0);
        // 7 bytes, one message: 7 + 16 + 64
        expect(worstCaseInputTokens(['refunds'])).toBe(87);
        // Chinese is 3 bytes a character and emoji 4: the ceiling grows with them, so a long text in Chinese is never held short
        expect(worstCaseInputTokens(['退款政策'])).toBe(12 + 16 + 64);
        expect(worstCaseInputTokens(['🙂'])).toBe(4 + 16 + 64);
        expect(worstCaseInputTokens(['a', 'b'], 3)).toBe(2 + 48 + 64);
    });
});

describe('The bodies of the routes of the credits', () => {
    it('a pack needs name, credits and price, in the one currency of the project; what it sells never changes after', () => {
        expect(parsePackBody({ name: 'Small', credits: 500, price: 700, currency: 'USD' }, true)).toEqual({ name: 'Small', credits: 500, price: 700, currency: 'USD' });
        expect(parsePackBody({ name: 'Small', credits: 500, price: 700 }, true)).toEqual({ name: 'Small', credits: 500, price: 700, currency: 'USD' });
        expect(parsePackBody({ name: 'Small', credits: 500, price: 700, currency: 'usd' }, true)).toEqual(expect.objectContaining({ currency: 'USD' }));
        expect(() => parsePackBody({ name: 'x', credits: 5, price: 700, currency: 'EUR' }, true))
            .toThrow(expect.objectContaining({ code: 'invalid', fieldErrors: [{ field: 'currency', code: 'invalid', params: { currency: 'USD' } }] }));
        expect(() => parsePackBody(null, true)).toThrow(/name must be/);
        expect(() => parsePackBody({ name: 'x', credits: 0, price: 700, currency: 'USD' }, true)).toThrow(/credits must be/);
        expect(() => parsePackBody({ name: 'x', credits: 5, price: 7.5, currency: 'USD' }, true)).toThrow(/price must be/);
        expect(() => parsePackBody({ name: 'x', credits: 5, price: 700, currency: 'dollars' }, true)).toThrow(/currency must be USD/);
        expect(parsePackBody({ name: 'Renamed', is_active: false, sort_order: 2 }, false)).toEqual({ name: 'Renamed', is_active: false, sort_order: 2 });
        expect(parsePackBody({}, false)).toEqual({});
        expect(() => parsePackBody({ price: 1 }, false)).toThrow(expect.objectContaining({ code: 'in_use' }));
        expect(() => parsePackBody({ is_active: 'no' }, false)).toThrow(/is_active must be/);
        expect(() => parsePackBody({ sort_order: 1.5 }, false)).toThrow(/sort_order must be/);
    });

    it('a rate needs provider, model and the two rates; provider and model never change', () => {
        expect(parseRateBody({ provider: '*', model: 'gpt-x', input_per_million: 0, output_per_million: 10 }, true))
            .toEqual({ provider: '*', model: 'gpt-x', input_per_million: 0, output_per_million: 10 });
        expect(parseRateBody({ input_per_million: 5, cached_input_per_million: null }, false)).toEqual({ input_per_million: 5, cached_input_per_million: null });
        expect(() => parseRateBody({ cached_input_per_million: -1 }, false)).toThrow(/cached_input_per_million/);
        expect(() => parseRateBody({ model: 'other' }, false)).toThrow(/never change/);
        expect(() => parseRateBody({ provider: 'x'.repeat(51), model: 'm', input_per_million: 1, output_per_million: 1 }, true)).toThrow(/provider must be/);
    });

    it('an adjustment needs an amount other than 0 and a reason; the owner and the id come from the path and the query', () => {
        expect(parseAdjustBody({ amount: -5, reason: 'goodwill' })).toEqual({ amount: -5, reason: 'goodwill' });
        expect(() => parseAdjustBody({ amount: 0, reason: 'x' })).toThrow(/amount must be/);
        expect(() => parseAdjustBody({ amount: 5 })).toThrow(/reason must be/);
        expect(walletOwnerOf(fakeRequest({ params: { ownerType: 'user', ownerId: 'u1' } as any }))).toEqual(userOwner('u1'));
        expect(walletOwnerOf(fakeRequest({ params: { ownerType: 'organization', ownerId: 'o1' } as any }))).toEqual(organizationOwner('o1'));
        expect(() => walletOwnerOf(fakeRequest({ params: { ownerType: 'team', ownerId: 'o1' } as any }))).toThrow(/ownerType/);
        expect(() => walletOwnerOf(fakeRequest({ params: { ownerType: 'user', ownerId: 'x'.repeat(101) } as any }))).toThrow(/ownerId/);
        expect(rowIdOf(fakeRequest({ query: { id: '7' } as any }))).toBe(7);
        expect(() => rowIdOf(fakeRequest({ query: { id: 'x' } as any }))).toThrow(/id must be/);
    });
});

describe('Whose credits a call uses', () => {
    it('single mode: the user (null for the system); multi mode: the active organization, else fail closed', async () => {
        expect(creditOwnerOf('u1')).toEqual({ type: 'user', id: 'u1', tenantId: null });
        expect(creditOwnerOf(null)).toBeNull();
        setTenancyModeForTests('multi');
        expect(runWithTenant('org-1', () => creditOwnerOf('u1'))).toEqual({ type: 'organization', id: 'org-1', tenantId: 'org-1' });
        expect(() => creditOwnerOf('u1')).toThrow(/organization/);
        expect(await withoutTenant('a job', async () => creditOwnerOf('u1'))).toEqual(userOwner('u1'));
    });

    it('a payment and a period say their owner themselves', () => {
        expect(ownerOfPayment(Object.assign(new Payment(), { user_id: 'u1', organization_id: null }))).toEqual(userOwner('u1'));
        expect(ownerOfPayment(Object.assign(new Payment(), { user_id: 'u1', organization_id: 'o1' }))).toEqual(organizationOwner('o1'));
        const period = { owner: { type: 'organization', id: 'o2' } } as any;
        expect(ownerOfPeriod(period)).toEqual(organizationOwner('o2'));
        expect(ownerOfPeriod({ owner: { type: 'user', id: 'u2' } } as any)).toEqual(userOwner('u2'));
        expect(packOfPayment(Object.assign(new Payment(), { metadata: JSON.stringify({ credit_pack_id: '3', credits: '500' }) }))).toEqual({ packId: 3, credits: 500 });
    });
});

/** A meter that records what AIClient asks it. */
class RecordingMeter implements IAICreditMeter {
    readonly estimates: AICallEstimate[] = [];
    readonly settled: AICallOutcome[] = [];
    released = 0;
    constructor(private readonly answer: 'hold' | 'none' | 'refuse' = 'hold', private readonly failSettle = false) {}
    async reserve(estimate: AICallEstimate) {
        this.estimates.push(estimate);
        if (this.answer === 'refuse') throw new AICreditsError('not enough');
        if (this.answer === 'none') return null;
        return {
            settle: async (outcome: AICallOutcome) => { if (this.failSettle) throw new Error('db down'); this.settled.push(outcome); },
            release: async () => { this.released++; },
        };
    }
}

describe('AIClient holds, settles and releases the credits of every model call', () => {
    const context = { purpose: 'chat', userId: 'u1' };

    it('holds the estimate (text + max_tokens), then settles the real usage with its ai_usage row', async () => {
        const meter = new RecordingMeter();
        useCreditMeter(meter);
        const fake = new FakeProvider({ replies: [{ text: 'hi', usage: { inputTokens: 40, outputTokens: 5 } }, 'again'] });
        const client = new AIClient(fake, { profile: 'default', recorder: new MemoryUsageRecorder(), maxOutputTokens: 300 });
        await client.chat({ system: 'abc', messages: [{ role: 'user', content: 'hello' }], maxTokens: 64 }, context);
        expect(meter.estimates[0]).toEqual({ operation: 'chat', provider: 'fake', model: 'fake-chat', inputTokens: expect.any(Number), outputTokens: 64 });
        expect(meter.estimates[0].inputTokens).toBeGreaterThan(2);
        expect(meter.settled[0]).toEqual({ provider: 'fake', model: 'fake-chat', usage: { inputTokens: 40, outputTokens: 5, totalTokens: 45 }, usageId: 1 });
        // Without max_tokens in the request, the max_tokens of the profile; streamed calls too
        await client.chatStream({ messages: [{ role: 'user', content: 'x' }], model: 'other' }, context, () => undefined);
        expect(meter.estimates[1]).toEqual(expect.objectContaining({ model: 'other', outputTokens: 300 }));
        expect(meter.settled).toHaveLength(2);
    });

    it('a call that fails releases everything; not enough credits means the provider is never called', async () => {
        const meter = new RecordingMeter();
        useCreditMeter(meter);
        const fake = new FakeProvider({ replies: [{ error: new AIError('timeout', 'slow') }] });
        await expect(new AIClient(fake, { profile: 'x' }).chat({ messages: [] }, context)).rejects.toThrow('slow');
        expect(meter.released).toBe(1);
        expect(meter.settled).toHaveLength(0);

        useCreditMeter(new RecordingMeter('refuse'));
        const untouched = new FakeProvider();
        await expect(new AIClient(untouched, { profile: 'x' }).chat({ messages: [] }, context)).rejects.toBeInstanceOf(AICreditsError);
        expect(untouched.requests).toHaveLength(0);
    });

    it('embeddings hold their input; a call that needs no credits, or a settle that fails, never breaks the call', async () => {
        const meter = new RecordingMeter();
        useCreditMeter(meter);
        const fake = new FakeProvider({ dimensions: 4 });
        await new AIClient(fake, { profile: 'embeddings' }).embed(['abcdef', 'ghi'], context);
        // 3.1.2 the worst case: 9 bytes, two texts (16 each) and the call (64)
        expect(meter.estimates[0]).toEqual({ operation: 'embed', provider: 'fake', model: 'fake-hashing-embeddings', inputTokens: 105, outputTokens: 0 });
        // The recorder of the client gives no id: the settle says so
        expect(meter.settled[0].usageId).toBeNull();

        useCreditMeter(new RecordingMeter('none'));
        expect((await new AIClient(fake, { profile: 'x' }).chat({ messages: [] }, context)).provider).toBe('fake');
        useCreditMeter(new RecordingMeter('hold', true));
        expect((await new AIClient(fake, { profile: 'x' }).chat({ messages: [] }, context)).provider).toBe('fake');
    });
});

describe('The cached input tokens reported by the provider', () => {
    /** A fetch double that answers [answer] once. */
    const fetchOnce = (answer: { body?: unknown; stream?: string[] }) => async () => ({
        ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(answer.body ?? {}),
        body: answer.stream ? (async function* () { for (const chunk of answer.stream!) yield chunk; })() : undefined,
    });
    const provider = (fetchImpl: any) => new OpenAICompatibleProvider({
        name: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'test-key-not-real', model: 'model-a', embeddingModel: 'embed-a',
        temperature: 0, maxTokens: 16, timeoutMs: 1000, maxRetries: 0, retryBaseDelayMs: 1, maxConcurrency: 1, fetchImpl, sleep: async () => undefined,
    });

    it('the OpenAI-compatible adapter keeps the cached part of the prompt (answer and stream); none reported, none kept', async () => {
        const usage = { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105, prompt_tokens_details: { cached_tokens: 60 } };
        const answer = await provider(fetchOnce({ body: { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage } })).chat({ messages: [] });
        expect(answer.usage).toEqual({ inputTokens: 100, outputTokens: 5, totalTokens: 105, cachedInputTokens: 60 });
        const streamed = await provider(fetchOnce({ stream: [`data: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`] })).chatStream({ messages: [] }, () => undefined);
        expect(streamed.usage.cachedInputTokens).toBe(60);
        expect(usageOf(1, 1, 2, 0)).toEqual({ inputTokens: 1, outputTokens: 1, totalTokens: 2 });
        // 40 at the input rate, 60 at the cached rate (0)
        expect(creditsOf({ ...RATE, cachedInputPerMillion: 0 }, answer.usage)).toBe(1);
    });
});

describe('The meter of the database', () => {
    const service = new CreditService();
    let blocked: { blocked: boolean; reason: any } = { blocked: false, reason: null };
    // 3.1.4: no plan says what the owner may use (every model is open); AITiers.test.ts checks the plans
    // 3.1.5: no monthly cap of 0 (CreditCaps.test.ts checks the caps)
    const meter = new DatabaseCreditMeter(service, { statusOf: async () => blocked }, { accessOf: async () => OPEN_ACCESS }, { assertSomeCredits: async () => undefined });
    const estimate: AICallEstimate = { operation: 'chat', provider: 'fake', model: 'fake-chat', inputTokens: 1000, outputTokens: 250 };

    it('needs nothing while the module is off, for the system, or for a model whose rate is 0', async () => {
        const rate = jest.spyOn(service.repository, 'rateFor');
        expect(await meter.reserve(estimate, { purpose: 'chat', userId: 'u1' })).toBeNull();
        config.MODULES.credits = true;
        expect(await meter.reserve(estimate, { purpose: 'chat' })).toBeNull();
        rate.mockResolvedValue({ inputPerMillion: 0, outputPerMillion: 0, cachedInputPerMillion: null });
        expect(await meter.reserve(estimate, { purpose: 'chat', userId: 'u1' })).toBeNull();
    });

    it('holds the credits of the estimate, settles the real usage at the rate of the model that answered, or releases them', async () => {
        config.MODULES.credits = true;
        jest.spyOn(service.repository, 'rateFor').mockResolvedValue(RATE);
        const reserve = jest.spyOn(service, 'reserve').mockResolvedValue({ id: 9 } as any);
        const settle = jest.spyOn(service, 'settle').mockResolvedValue(1);
        const release = jest.spyOn(service, 'release').mockResolvedValue(true);
        const hold = await meter.reserve(estimate, { purpose: 'chat', userId: 'u1', runId: 'r1' });
        expect(reserve).toHaveBeenCalledWith(userOwner('u1'), 2, 'chat', 'r1', 'u1', null, null);
        await hold!.settle({ provider: 'fake', model: 'fake-chat', usage: { inputTokens: 10, outputTokens: 1, totalTokens: 11 }, usageId: 5 });
        expect(settle).toHaveBeenCalledWith(9, 1, 'chat fake/fake-chat', 'ai_usage:5');
        await hold!.settle({ provider: 'fake', model: 'fake-chat', usage: { inputTokens: 10, outputTokens: 1, totalTokens: 11 }, usageId: null });
        expect(settle).toHaveBeenLastCalledWith(9, 1, 'chat fake/fake-chat', null);
        await hold!.release();
        expect(release).toHaveBeenCalledWith(9, 'released');
    });

    it('not enough credits is an AICreditsError (402); any other error goes up as it is', async () => {
        config.MODULES.credits = true;
        jest.spyOn(service.repository, 'rateFor').mockResolvedValue(RATE);
        jest.spyOn(service, 'reserve').mockRejectedValueOnce(new CreditError('insufficient_credits', 'This needs 2'));
        await expect(meter.reserve(estimate, { purpose: 'chat', userId: 'u1' })).rejects.toBeInstanceOf(AICreditsError);
        jest.spyOn(service, 'reserve').mockRejectedValueOnce(new Error('db down'));
        await expect(meter.reserve(estimate, { purpose: 'chat', userId: 'u1' })).rejects.toThrow('db down');
    });

    it('3.1.2: a model the margins block is refused before anything is held, also for the system', async () => {
        config.MODULES.credits = true;
        const reserve = jest.spyOn(service, 'reserve');
        blocked = { blocked: true, reason: 'below_margin' };
        try {
            await expect(meter.reserve(estimate, { purpose: 'chat', userId: 'u1' })).rejects.toMatchObject({ code: 'model_blocked' });
            await expect(meter.reserve(estimate, { purpose: 'chat' })).rejects.toMatchObject({ code: 'model_blocked' });
            expect(reserve).not.toHaveBeenCalled();
        } finally {
            blocked = { blocked: false, reason: null };
        }
    });
});

describe('RequireCredits and the answers of the errors', () => {
    const call = async (middleware: any, jwt: any) => {
        const req = fakeRequest();
        const res = fakeResponse();
        withLocals(req, res, jwt);
        const next = jest.fn();
        await middleware(req, res, next);
        return { res, next };
    };

    it('the middleware: 401 without JWT, next() while the module is off or with enough credits, 402 otherwise', async () => {
        expect((await call(requireCredits(5), null)).res.statusCode).toBe(401);
        expect((await call(requireCredits(5), { id: 'u1' })).next).toHaveBeenCalledWith();
        config.MODULES.credits = true;
        const balance = jest.spyOn(creditService(), 'balanceOf').mockResolvedValue({ balance: 10, reserved: 2, available: 8, total: 8, expiringSoon: [] });
        expect((await call(requireCredits(5), { id: 'u1' })).next).toHaveBeenCalledWith();
        const short = await call(requireCredits(9), { id: 'u1' });
        expect(short.res.statusCode).toBe(402);
        expect(short.res.body.data).toEqual({ reason: 'insufficient_credits' });
        expect(short.next).not.toHaveBeenCalled();
        balance.mockRejectedValueOnce(new Error('db down'));
        expect((await call(requireCredits(1), { id: 'u1' })).next).toHaveBeenCalledWith(expect.any(Error));
        // A request without a user (the system) has no wallet
        expect(await hasCredits('', 1)).toBe(false);
    });

    it('RequestHandlerBuilder.requireCredits is checked with the permission of the route (402)', async () => {
        config.MODULES.credits = true;
        jest.spyOn(creditService(), 'balanceOf').mockResolvedValue({ balance: 3, reserved: 0, available: 3, total: 3, expiringSoon: [] });
        const validation = new GenericValidation();
        const answer = async (credits: number) => {
            const req = fakeRequest();
            const res = fakeResponse();
            withLocals(req, res, { id: 'u1', role: 'CUSTOMER' } as any);
            const handler = new RequestHandlerBuilder(res, req).setMethod('x').requireCredits(credits).build();
            return { result: await validation.validateRole(handler, 'CUSTOMER', '', res.locals.httpExec), res };
        };
        expect((await answer(3)).result).toBe(true);
        const refused = await answer(4);
        expect(refused.res.statusCode).toBe(402);
        expect(refused.res.body.info).toMatch(/not enough AI credits/);
        expect(refused.res.body.data).toEqual({ reason: 'insufficient_credits' });
    });

    it('each error of the credits has its status; the errors of the payments answer as on every payment route', async () => {
        const statusOf = async (error: unknown) => {
            const res = fakeResponse();
            await answerRuleErrorOrGeneral(new HttpAction(res), error, CREDIT_RULES, { method: 'm', controller: 'c' });
            return res.statusCode;
        };
        expect(await statusOf(new CreditError('insufficient_credits', 'x'))).toBe(402);
        const noCredits = fakeResponse();
        await answerRuleErrorOrGeneral(new HttpAction(noCredits), new CreditError('insufficient_credits', 'x'), CREDIT_RULES, { method: 'm', controller: 'c' });
        expect(noCredits.body.data).toEqual({ reason: 'insufficient_credits' });
        expect(await statusOf(new CreditError('not_found', 'x'))).toBe(404);
        expect(await statusOf(new CreditError('invalid', 'x'))).toBe(400);
        expect(await statusOf(new CreditError('below_zero', 'x'))).toBe(409);
        expect(await statusOf(new CreditError('idempotency_key_reused', 'x'))).toBe(422);
        expect(await statusOf(new PaymentError('idempotency_key_required', 'x'))).toBe(400);
        const res = fakeResponse();
        await answerRuleErrorOrGeneral(new HttpAction(res), new AICreditsError('not enough'), AI_RULES, { method: 'm', controller: 'c' });
        expect(res.statusCode).toBe(402);
        expect(res.body.data).toEqual({ reason: 'insufficient_credits' });
    });
});

describe('The module credits', () => {
    it('gives the credits of each period through the durable queue when it is on, else in the same process', () => {
        const bus = { on: jest.fn(), onDurable: jest.fn(), off: jest.fn() };
        creditsModule.subscribers!(bus);
        expect(bus.onDurable).toHaveBeenCalledWith('billing.period_started', expect.any(Function), { name: 'credits:period-grant' });
        config.MODULES.queue = false;
        try {
            creditsModule.subscribers!(bus);
            expect(bus.on).toHaveBeenCalledWith('billing.period_started', expect.any(Function), { name: 'credits:period-grant' });
        } finally {
            config.MODULES.queue = true;
        }
    });

    it('its job runs the maintenance, its seed adds the default rate, its subscriber gives the period, its load sets the meter and the payments of packs', async () => {
        const maintenance = jest.spyOn(creditService(), 'runMaintenance').mockResolvedValue({ released: 0, expired: 0 });
        // 3.1.3: then the automatic payments (when the payments are on)
        const autoPay = jest.spyOn(autoPayService(), 'runMaintenance').mockResolvedValue(0);
        await creditsModule.jobs![0].handler();
        expect(maintenance).toHaveBeenCalled();
        autoPay.mockRestore();
        const query = jest.fn();
        await creditsModule.seed!({ query } as any, config);
        expect(query).toHaveBeenCalledWith(expect.stringContaining("('*', '*', 250, 1250)"));
        await seedCreditRates({ query } as any);

        const grant = jest.spyOn(creditService(), 'grantPeriod').mockResolvedValue(true);
        const bus = { on: jest.fn(), onDurable: jest.fn(), off: jest.fn() };
        creditsModule.subscribers!(bus);
        await bus.onDurable.mock.calls[0][1]({ periodId: 1 });
        expect(grant).toHaveBeenCalledWith({ periodId: 1 });

        creditsModule.onLoad!();
        expect(paymentPurposeHandler('credit_pack')).not.toBeNull();
        expect(paymentPurposeHandler('nothing')).toBeNull();
        const granted = jest.spyOn(creditService(), 'grant').mockResolvedValue(true);
        const takenBack = jest.spyOn(creditService(), 'takeBackPurchase').mockResolvedValue(0);
        const payment = Object.assign(new Payment(), { id: 4, user_id: 'u1', organization_id: null, metadata: JSON.stringify({ credit_pack_id: '2', credits: '300' }) });
        await paymentPurposeHandler('credit_pack')!.succeeded(payment, null as any);
        expect(granted).toHaveBeenCalledWith(userOwner('u1'), expect.objectContaining({ type: 'purchase', credits: 300, key: 'payment:4', paymentId: 4 }));
        await paymentPurposeHandler('credit_pack')!.refunded(payment, { id: 1 } as any, null as any);
        expect(takenBack).toHaveBeenCalled();
    });
});

describe('The ledger is insert only', () => {
    const sourcesOf = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
        entry.isDirectory() ? sourcesOf(path.join(dir, entry.name)) : [fs.readFileSync(path.join(dir, entry.name), 'utf8')]);

    it('no SQL and no method of the code edits or deletes a row of credit_ledger', () => {
        const code = [...sourcesOf(path.join(ROOT, 'tenshi')), ...sourcesOf(path.join(ROOT, 'src'))].join('\n');
        expect(code).toMatch(/INSERT|insert\(CreditLedgerEntry/);
        expect(code).not.toMatch(/(UPDATE|DELETE\s+FROM)\s+`?credit_ledger/i);
        expect(code).not.toMatch(/\.(update|delete|remove|save|softDelete|increment|decrement)\(\s*CreditLedgerEntry/);
        expect(code).not.toMatch(/new GenericRepository\(\s*CreditLedgerEntry/);
    });

    it('no route of the credits writes the ledger other than with a new row (no PUT, PATCH or DELETE)', () => {
        const routes = new CreditRoutes().getRouter().stack
            .filter((layer: any) => layer.route)
            .map((layer: any) => `${Object.keys(layer.route.methods)[0].toUpperCase()} ${layer.route.path}`);
        expect(routes).toEqual(expect.arrayContaining(['GET /me/credits', 'GET /me/credits/history', 'POST /credits/wallets/:ownerType/:ownerId/adjust']));
        // 3.1.3 and 3.1.5: the automatic payment and the monthly caps are choices of the owner (credit_auto_pay, credit_caps), never rows of the ledger
        expect(routes.filter((route: string) => /^(PUT|PATCH|DELETE) /.test(route) && !route.endsWith('/me/credits/auto-pay') && !route.endsWith('/me/credits/caps'))).toEqual([]);
    });
});
