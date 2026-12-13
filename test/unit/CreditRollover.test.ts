import ConfigManager from '@TenshiJS/config/ConfigManager';
import { addMonths, carryOf, monthSlot, monthsIn, startedSlots, trialCredits } from '@TenshiJS/credits/CreditMath';
import { packExpiry } from '@TenshiJS/credits/CreditPurchases';

/*
    3.1.3, without a database: the months of a long period (an annual plan gets its credits every
    month), what a plan keeps for the next period, the credits of a free trial and when a pack expires.
*/

const config = ConfigManager.getInstance().getConfig();
const day = (text: string) => new Date(`${text}T00:00:00Z`);

describe('The months of a period', () => {
    it('adds months keeping the day, or the last day of a shorter month', () => {
        expect(addMonths(day('2026-01-31'), 1)).toEqual(day('2026-02-28'));
        expect(addMonths(day('2028-01-31'), 1)).toEqual(day('2028-02-29'));
        expect(addMonths(day('2026-12-15'), 1)).toEqual(day('2027-01-15'));
        expect(addMonths(day('2026-03-31'), -1)).toEqual(day('2026-02-28'));
    });

    it('a month or less is one part; a year is twelve; 45 days are two', () => {
        expect(monthsIn(day('2026-01-01'), day('2026-02-01'))).toBe(1);
        expect(monthsIn(day('2026-01-01'), day('2026-01-15'))).toBe(1);
        expect(monthsIn(day('2026-01-01'), day('2027-01-01'))).toBe(12);
        expect(monthsIn(day('2026-01-01'), day('2026-02-15'))).toBe(2);
    });

    it('each part ends a month later or at the end of the period; the parts that began are given', () => {
        expect(monthSlot(day('2026-01-01'), day('2027-01-01'), 0)).toEqual({ from: day('2026-01-01'), to: day('2026-02-01') });
        expect(monthSlot(day('2026-01-01'), day('2026-02-15'), 1)).toEqual({ from: day('2026-02-01'), to: day('2026-02-15') });
        expect(startedSlots(day('2026-01-01'), day('2027-01-01'), day('2026-01-20'))).toBe(1);
        expect(startedSlots(day('2026-01-01'), day('2027-01-01'), day('2026-03-01'))).toBe(3);
        expect(startedSlots(day('2026-01-01'), day('2027-01-01'), day('2030-01-01'))).toBe(12);
    });
});

describe('What a plan keeps, and the credits of a trial', () => {
    it('keeps what is free, up to what the plan keeps minus what it already carries', () => {
        expect(carryOf(70, 60, 0)).toBe(60);
        expect(carryOf(20, 60, 0)).toBe(20);
        expect(carryOf(70, 60, 50)).toBe(10);
        expect(carryOf(70, 60, 80)).toBe(0);
        expect(carryOf(70, 0, 0)).toBe(0);
    });

    it('a trial gets every credit while the models cost nothing, else only what its budget pays', () => {
        expect(trialCredits(5000, 0, 0)).toBe(5000);
        expect(trialCredits(5000, 0, 0.0005)).toBe(0);
        // US$ 1 at US$ 0.0005 a credit: 2000
        expect(trialCredits(5000, 1, 0.0005)).toBe(2000);
        expect(trialCredits(1000, 1, 0.0005)).toBe(1000);
        expect(trialCredits(1000, 5, Number.POSITIVE_INFINITY)).toBe(0);
    });
});

describe('When a pack expires', () => {
    const saved = config.CREDITS.PACK_EXPIRY_MONTHS;
    afterEach(() => { config.CREDITS.PACK_EXPIRY_MONTHS = saved; });

    it('12 months after its payment by default; never with 0', () => {
        expect(saved).toBe(12);
        expect(packExpiry(day('2026-12-13'))).toEqual(day('2027-12-13'));
        config.CREDITS.PACK_EXPIRY_MONTHS = 0;
        expect(packExpiry(day('2026-12-13'))).toBeNull();
    });
});
