import ConfigManager from '@TenshiJS/config/ConfigManager';
import { useCreditMeter } from '@TenshiJS/ai/usage/CreditMeter';
import { AIClient } from '@TenshiJS/ai/AIClient';
import { OPEN_ACCESS } from '@TenshiJS/ai/AITiers';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { MemoryUsageRecorder } from '@TenshiJS/ai/usage/UsageRecorder';
import { creditActionPrices, declareCreditAction, forgetCreditActionForTests } from '@TenshiJS/credits/CreditActions';
import { creditService } from '@TenshiJS/credits/CreditService';
import { DatabaseCreditMeter } from '@TenshiJS/credits/DatabaseCreditMeter';
import { coveredByAction, releaseCreditSpend, spendCreditsFor, startCreditSpend } from '@TenshiJS/credits/SpendCredits';
import { fakeResponse } from '../support/http';

/*
    The fixed price of an action that calls the AI, without a database: while its price is reserved the tokens of its calls are not
    charged (free: coveredByAction(res), or credits > 0 in spendCreditsFor); turned off, at 0 or released, they are charged as usual.
*/

const config = ConfigManager.getInstance().getConfig();
const CODE = 'test_describe';
const PRICE = 5;
const request = { messages: [{ role: 'user' as const, content: 'Describe a blue cup' }], maxTokens: 64 };

describe('An action with a fixed price that calls the AI', () => {
    let price: { credits: number; active: boolean };
    let holds: string[];
    let charged: string[];
    let usage: MemoryUsageRecorder;
    let client: AIClient;

    beforeEach(() => {
        config.MODULES.credits = true;
        price = { credits: PRICE, active: true };
        holds = [];
        charged = [];
        declareCreditAction({ code: CODE, credits: PRICE, name: 'Describe' });
        jest.spyOn(creditActionPrices(), 'of').mockImplementation(async (code) => ({ code, name: 'Describe', description: null, translations: {}, ...price }));
        // Each hold keeps what it was for: "action:<code>" (the fixed price) or the purpose of a call (its tokens)
        jest.spyOn(creditService(), 'reserve').mockImplementation(async (_owner, _amount, purpose) => ({ id: holds.push(purpose) }) as any);
        jest.spyOn(creditService(), 'settle').mockImplementation(async (id, credits) => { charged.push(`${holds[id - 1]}=${credits}`); return credits; });
        jest.spyOn(creditService(), 'release').mockResolvedValue(true);
        jest.spyOn(creditService().repository, 'rateFor').mockResolvedValue({ inputPerMillion: 1000, outputPerMillion: 4000, cachedInputPerMillion: null });
        useCreditMeter(new DatabaseCreditMeter(creditService(), { statusOf: async () => ({ blocked: false, reason: null }) as any },
            { accessOf: async () => OPEN_ACCESS }, { assertSomeCredits: async () => undefined }));
        usage = new MemoryUsageRecorder();
        client = new AIClient(new FakeProvider({ replies: [{ text: 'A blue cup', usage: { inputTokens: 900, outputTokens: 60 } }] }), { profile: 'default', recorder: usage });
    });

    afterEach(() => {
        jest.restoreAllMocks();
        config.MODULES.credits = false;
        forgetCreditActionForTests(CODE);
        useCreditMeter(null);
    });

    const response = () => Object.assign(fakeResponse(), { end: jest.fn() }) as any;
    const describeProduct = (free: boolean) => client.chat(request, { purpose: 'describe', userId: 'u1', free });
    /** The charge runs on its own after the answer: waits for what is pending. */
    const answerOf = async (res: any) => { res.end(); await new Promise(resolve => setImmediate(resolve)); };

    it('reserved: the customer pays the price once, and the tokens are only measured', async () => {
        const res = response();
        expect(coveredByAction(res)).toBe(false);
        expect(await startCreditSpend(res, 'u1', CODE)).toBe('reserved');
        expect(coveredByAction(res)).toBe(true);
        await describeProduct(coveredByAction(res));
        await answerOf(res);
        expect(holds).toEqual([`action:${CODE}`]);
        expect(charged).toEqual([`action:${CODE}=${PRICE}`]);
        expect(usage.entries).toHaveLength(1);
    });

    it.each([['turned off', { credits: PRICE, active: false }], ['at 0', { credits: 0, active: true }]])('%s: nothing is reserved, so the tokens are charged as in any call', async (_name, now) => {
        price = now;
        const res = response();
        expect(await startCreditSpend(res, 'u1', CODE)).toBe('free');
        expect(coveredByAction(res)).toBe(false);
        await describeProduct(coveredByAction(res));
        await answerOf(res);
        expect(holds).toEqual(['describe']);
        // 900 tokens at 1000 and 60 at 4000 per million: 1.14, rounded up
        expect(charged).toEqual(['describe=2']);
    });

    it('a price that was released covers nothing any more', async () => {
        const res = response();
        await startCreditSpend(res, 'u1', CODE);
        releaseCreditSpend(res);
        expect(coveredByAction(res)).toBe(false);
        await answerOf(res);
        expect(charged).toEqual([]);
        expect(() => releaseCreditSpend(response())).not.toThrow();
    });

    it('while the module credits is off nothing is reserved', async () => {
        config.MODULES.credits = false;
        const res = response();
        expect(await startCreditSpend(res, 'u1', CODE)).toBe('free');
        expect(coveredByAction(res)).toBe(false);
    });

    it('without a request, spendCreditsFor gives the work what was reserved: free is credits > 0', async () => {
        await spendCreditsFor('u1', CODE, credits => describeProduct(credits > 0));
        expect(charged).toEqual([`action:${CODE}=${PRICE}`]);
        price = { credits: PRICE, active: false };
        await spendCreditsFor('u1', CODE, credits => describeProduct(credits > 0));
        expect(charged).toEqual([`action:${CODE}=${PRICE}`, expect.stringMatching(/^describe=[1-9]/)]);
    });
});
