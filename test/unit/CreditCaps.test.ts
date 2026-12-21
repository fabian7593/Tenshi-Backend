import ConfigManager, { normalizeCreditsConfig } from '@TenshiJS/config/ConfigManager';
import { CreditCapService, capMessageOf, capRefusalOf, monthStartOf, nextMonthOf, personCapOf, walletCapOf } from '@TenshiJS/credits/CreditCaps';
import { CreditError } from '@TenshiJS/credits/CreditErrors';
import { organizationOwner, userOwner } from '@TenshiJS/credits/CreditOwner';
import { DatabaseCreditMeter } from '@TenshiJS/credits/DatabaseCreditMeter';
import { OPEN_ACCESS } from '@TenshiJS/ai/AITiers';
import { AICreditsError } from '@TenshiJS/ai/AIErrors';
import { creditCapData } from '@TenshiJS/errors/RefusalReasons';
import { pauseMessage } from '@TenshiJS/ai/agents/RunMessages';
import { parseCapBody } from '@TenshiJS/builtin/credits/services/CreditCapAdminService';
import { capReachedNotice } from '@TenshiJS/builtin/notification/subscribers/CreditCapNotices';
import { SUPPORTED_LANGUAGES } from '@TenshiJS/i18n/Languages';
import * as ModuleRegistry from '@TenshiJS/modules/ModuleRegistry';

/*
    3.1.5, the monthly caps of the credits without a database: which cap wins, the month, the body of
    PUT /me/credits/caps, what a refusal says (402 data, notice, pause of a run) and the check of the
    reservations with a repository of memory. test/e2e/CreditCaps.e2e.test.ts checks them with real calls.
*/

const now = new Date('2026-12-13T10:00:00Z');

describe('the monthly caps: which one refuses', () => {
    const rows = [
        { scope: 'wallet' as const, subject: '', monthly_credits: 2000 },
        { scope: 'role' as const, subject: 'sales', monthly_credits: 300 },
        { scope: 'role' as const, subject: 'client', monthly_credits: 0 },
        { scope: 'user' as const, subject: 'lucia', monthly_credits: 800 },
    ];

    it('reads the cap of the wallet, of a role, and an exception that wins over its role', () => {
        expect(walletCapOf(rows)).toBe(2000);
        expect(walletCapOf(rows.slice(1))).toBeNull();
        expect(personCapOf(rows, 'ana', 'sales')).toEqual({ limit: 300, source: 'role' });
        expect(personCapOf(rows, 'lucia', 'sales')).toEqual({ limit: 800, source: 'user' });
        expect(personCapOf(rows, 'ana', 'client')).toEqual({ limit: 0, source: 'role' });
        expect(personCapOf(rows, 'ana', 'admin')).toBeNull();
        expect(personCapOf(rows, null, 'sales')).toBeNull();
    });

    it('the month is a calendar month (UTC); the caps start again on the first day of the next one', () => {
        expect(monthStartOf(now).toISOString()).toBe('2026-12-01T00:00:00.000Z');
        expect(nextMonthOf(now).toISOString()).toBe('2027-01-01T00:00:00.000Z');
    });

    it('reaching a cap exactly is allowed; passing it is refused; the wallet first; 0 refuses everything', () => {
        const person = { limit: 300, source: 'role' as const };
        expect(capRefusalOf({ wallet: 2000, walletUsed: 1900, person, personUsed: 250, amount: 50, now })).toBeNull();
        expect(capRefusalOf({ wallet: 2000, walletUsed: 1900, person, personUsed: 250, amount: 51, now }))
            .toEqual({ cap: 'person', source: 'role', limit: 300, used: 250, resetsAt: new Date('2027-01-01T00:00:00Z') });
        expect(capRefusalOf({ wallet: 2000, walletUsed: 1990, person, personUsed: 290, amount: 20, now }))
            .toEqual(expect.objectContaining({ cap: 'wallet', source: 'wallet', limit: 2000, used: 1990 }));
        expect(capRefusalOf({ wallet: null, walletUsed: 0, person: null, personUsed: 0, amount: 1_000_000, now })).toBeNull();
        // A cap of 0 refuses even a call that costs nothing; another cap never refuses it
        expect(capRefusalOf({ wallet: null, walletUsed: 0, person: { limit: 0, source: 'role' }, personUsed: 0, amount: 0, now }))
            .toEqual(expect.objectContaining({ cap: 'person', limit: 0 }));
        expect(capRefusalOf({ wallet: 10, walletUsed: 10, person: null, personUsed: 0, amount: 0, now })).toBeNull();
    });

    it('says which cap and when it starts again, in the 402 and in the text', () => {
        const refusal = { cap: 'person' as const, source: 'user' as const, limit: 800, used: 790, resetsAt: new Date('2027-01-01T00:00:00Z') };
        expect(creditCapData(refusal)).toEqual({ reason: 'credit_cap', cap: 'person', source: 'user', limit: 800, used: 790, resets_at: '2027-01-01T00:00:00.000Z' });
        expect(capMessageOf(refusal)).toContain('790 of 800');
        expect(capMessageOf(refusal)).toContain('2027-01-01');
        expect(capMessageOf({ ...refusal, limit: 0 })).toContain('Your role does not use AI credits');
        expect(capMessageOf({ ...refusal, cap: 'wallet', source: 'wallet' })).toContain('who manages the billing');
    });
});

describe('the monthly caps: the routes, the notice and the runs', () => {
    it('reads the body of PUT /me/credits/caps', () => {
        expect(parseCapBody({ scope: 'wallet', subject: 'ignored', monthly_credits: 2000 })).toEqual({ scope: 'wallet', subject: '', monthlyCredits: 2000 });
        expect(parseCapBody({ scope: 'role', subject: ' sales ', monthly_credits: 0 })).toEqual({ scope: 'role', subject: 'sales', monthlyCredits: 0 });
        expect(parseCapBody({ scope: 'user', subject: 'u-1', monthly_credits: null })).toEqual({ scope: 'user', subject: 'u-1', monthlyCredits: null });
        for (const body of [{}, { scope: 'team', monthly_credits: 1 }, { scope: 'role', monthly_credits: 1 }, { scope: 'wallet', monthly_credits: -1 },
                            { scope: 'wallet', monthly_credits: 1.5 }, { scope: 'wallet', monthly_credits: '10' }, { scope: 'user', subject: 'x'.repeat(101), monthly_credits: 1 }]) {
            expect(() => parseCapBody(body)).toThrow(CreditError);
        }
    });

    it('the notice says which cap in every language', () => {
        const notice = capReachedNotice({ cap: 'wallet', source: 'wallet', limit: 2000, used: 1990, resetsAt: '2027-01-01T00:00:00.000Z' });
        expect(notice.code).toBe('CREDITS_CAP_REACHED');
        for (const language of SUPPORTED_LANGUAGES) {
            expect(notice.texts[language].subject).not.toMatch(/capReached/);
            expect(notice.texts[language].message).toContain('1990');
            expect(notice.texts[language].message).toContain('2000');
        }
        expect(notice.texts.es.subject).toBe('La cuenta llegó a su tope mensual de créditos de IA');
        const none = capReachedNotice({ cap: 'person', source: 'role', limit: 0, used: 0, resetsAt: '2027-01-01T00:00:00.000Z' });
        expect(none.texts.es.message).toContain('Tu rol no usa créditos de IA');
        expect(none.payload).toEqual({ cap: 'person', source: 'role', limit: 0, used: 0, resets_at: '2027-01-01T00:00:00.000Z' });
    });

    it('a run paused by a cap says which one and when it starts again', () => {
        expect(pauseMessage('budget', { credits: 'cap', cap: 'person', limit: 300, resets_at: '2027-01-01T00:00:00.000Z' }))
            .toBe('We stopped because the monthly cap of AI credits for you was reached. Continue when it starts again on 2027-01-01, ask to raise it, or close here.');
        expect(pauseMessage('budget', { credits: 'cap', cap: 'wallet', limit: 0, resets_at: '2027-01-01T00:00:00.000Z' })).toContain('for the whole account');
    });

    it('CREDITS.CAPS.ENABLED is on by default', () => {
        expect(normalizeCreditsConfig({}).CAPS).toEqual({ ENABLED: true });
        expect(normalizeCreditsConfig({ CAPS: { ENABLED: false } }).CAPS).toEqual({ ENABLED: false });
    });
});

describe('the monthly caps: the check of the reservations', () => {
    const caps = ConfigManager.getInstance().getConfig().CREDITS.CAPS;
    const saved = caps.ENABLED;
    afterEach(() => { caps.ENABLED = saved; });

    /** A repository of memory: [rows] are the caps, [used] what each person (or "" the wallet) used, [role] the role of each member. */
    function serviceWith(rows: Array<{ scope: string; subject: string; monthly_credits: number }>, used: Record<string, number>, role: Record<string, string>) {
        const query = jest.fn(async (sql: string, params: unknown[]) => {
            if (sql.startsWith('SELECT scope')) return rows;
            if (sql.startsWith('SELECT role_code')) return role[String(params[1])] ? [{ role_code: role[String(params[1])] }] : [];
            if (sql.includes('user_id = ?')) return [{ used: used[String(params[1])] ?? 0 }];
            return [{ used: used[''] ?? 0 }];
        });
        const publish = jest.fn(async () => undefined);
        const repository = { getEntityManager: async () => ({ query }), findWallet: async () => ({ id: 7 }) } as any;
        return { service: new CreditCapService(repository, { publish } as any), query, publish };
    }

    it('nothing is read beyond the caps when the wallet has none, or when the caps are off', async () => {
        caps.ENABLED = true;
        const { service, query } = serviceWith([], {}, {});
        await service.checkReservation({ owner: organizationOwner('o-1'), walletId: 7, amount: 50, userId: 'ana' }, now);
        expect(query).toHaveBeenCalledTimes(1);
        caps.ENABLED = false;
        const off = serviceWith([{ scope: 'wallet', subject: '', monthly_credits: 0 }], {}, {});
        await off.service.checkReservation({ owner: organizationOwner('o-1'), walletId: 7, amount: 50, userId: 'ana' }, now);
        expect(off.query).not.toHaveBeenCalled();
    });

    it('refuses with the cap of the role of the member, tells it once a month, and lets an exception go on', async () => {
        caps.ENABLED = true;
        const { service, publish } = serviceWith(
            [{ scope: 'role', subject: 'sales', monthly_credits: 300 }, { scope: 'user', subject: 'lucia', monthly_credits: 800 }],
            { ana: 280, lucia: 500 }, { ana: 'sales', lucia: 'sales' });
        const state = { owner: organizationOwner('o-1'), walletId: 7, amount: 50, userId: 'ana' };
        const refused = await service.checkReservation(state, now).catch((error: unknown) => error) as CreditError;
        expect(refused).toBeInstanceOf(CreditError);
        expect(refused.code).toBe('cap_reached');
        expect(refused.cap).toEqual(expect.objectContaining({ cap: 'person', source: 'role', limit: 300, used: 280 }));
        await expect(service.checkReservation(state, now)).rejects.toThrow(CreditError);
        await new Promise(resolve => setImmediate(resolve));
        expect(publish).toHaveBeenCalledTimes(1);
        expect(publish).toHaveBeenCalledWith('credits.cap_reached', expect.objectContaining({ userId: 'ana', organizationId: 'o-1', cap: 'person', month: '2026-12' }));
        await expect(service.checkReservation({ ...state, userId: 'lucia' }, now)).resolves.toBeUndefined();
    });

    it('a personal wallet only has the cap of the wallet; a call that costs 0 is refused only by a cap of 0', async () => {
        caps.ENABLED = true;
        const { service } = serviceWith([{ scope: 'wallet', subject: '', monthly_credits: 100 }, { scope: 'role', subject: 'client', monthly_credits: 0 }],
            { '': 90 }, { ana: 'client' });
        await expect(service.checkReservation({ owner: userOwner('ana'), walletId: 7, amount: 10, userId: 'ana' }, now)).resolves.toBeUndefined();
        await expect(service.checkReservation({ owner: userOwner('ana'), walletId: 7, amount: 11, userId: 'ana' }, now)).rejects.toThrow('90 of 100');
        await expect(service.assertSomeCredits(userOwner('ana'), 'ana', now)).resolves.toBeUndefined();
        await expect(service.assertSomeCredits(organizationOwner('o-1'), 'ana', now)).rejects.toThrow('Your role does not use AI credits');
    });

    it('the AI meter: a cap is an AICreditsError with the cap; a call that costs 0 asks the caps', async () => {
        jest.spyOn(ModuleRegistry, 'isModuleActive').mockReturnValue(true);
        const cap = { cap: 'person' as const, source: 'role' as const, limit: 0, used: 0, resetsAt: new Date('2027-01-01T00:00:00Z') };
        const reserve = jest.fn(async () => { throw new CreditError('cap_reached', 'capped').withCap(cap); });
        const rateFor = jest.fn(async () => ({ inputPerMillion: 1000, outputPerMillion: 1000 }));
        const assertSomeCredits = jest.fn(async () => undefined);
        const meter = new DatabaseCreditMeter({ reserve, repository: { rateFor } } as any, { statusOf: async () => ({ blocked: false }) as any },
            { accessOf: async () => OPEN_ACCESS }, { assertSomeCredits });
        const estimate = { provider: 'fake', model: 'fake-local', operation: 'chat', inputTokens: 1000, outputTokens: 1000 } as any;
        const refused = await meter.reserve(estimate, { userId: 'ana', purpose: 'chat' } as any).catch((error: unknown) => error) as AICreditsError;
        expect(refused).toBeInstanceOf(AICreditsError);
        expect(refused.code).toBe('insufficient_credits');
        expect(refused.cap).toEqual(cap);
        expect(reserve).toHaveBeenCalledWith(expect.anything(), expect.any(Number), 'chat', null, 'ana', null, null);

        rateFor.mockResolvedValue({ inputPerMillion: 0, outputPerMillion: 0 });
        await expect(meter.reserve(estimate, { userId: 'ana', purpose: 'chat' } as any)).resolves.toBeNull();
        expect(assertSomeCredits).toHaveBeenCalledWith(expect.objectContaining({ id: 'ana' }), 'ana', expect.any(Date), null);
        jest.restoreAllMocks();
    });
});
