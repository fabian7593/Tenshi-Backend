import { decideChange, assertChangeAllowed } from '@TenshiJS/billing/ChangeDecision';

const DAY = 86_400_000;
const price = (id: number, amount: number): any => ({ id, amount, currency: 'usd', type: 'recurring', interval: 'month', intervalCount: 1 });
const sub = (now: Date, status = 'active'): any => ({ status, current_period_start: new Date(now.getTime() - 10 * DAY), current_period_end: new Date(now.getTime() + 20 * DAY) });

describe('decideChange (B1: one decision for the quote and the change)', () => {
    const now = new Date('2026-06-15T12:00:00Z');
    it('an upgrade applies now: the unused part is a credit, the rest is charged', () => {
        const decision = decideChange(sub(now), price(1, 1000), price(2, 3000), now, true);
        expect(decision).toEqual(expect.objectContaining({ kind: 'upgrade', when: 'now', trial: false, credit: 666, charge: 2334 }));
        expect(decision.newPeriodStart).toEqual(now);
    });
    it('a downgrade waits for the end of the period (or applies now when the setting is off)', () => {
        const waiting = decideChange(sub(now), price(2, 3000), price(1, 1000), now, true);
        expect(waiting).toEqual(expect.objectContaining({ kind: 'downgrade', when: 'period_end', charge: 0, credit: 0 }));
        expect(waiting.effectiveAt).toEqual(new Date(now.getTime() + 20 * DAY));
        expect(decideChange(sub(now), price(2, 3000), price(1, 1000), now, false).when).toBe('now');
    });
    it('in a trial there is no money and the dates stay', () => {
        const trial = sub(now, 'trialing');
        const decision = decideChange(trial, price(1, 1000), price(2, 3000), now, true);
        expect(decision).toEqual(expect.objectContaining({ trial: true, credit: 0, charge: 0, leftover: 0 }));
        expect(decision.newPeriodEnd).toEqual(trial.current_period_end);
    });
    it('assertChangeAllowed explains why a change is not possible', () => {
        expect(() => assertChangeAllowed(null, null, price(2, 1))).toThrow(/no current subscription/);
        expect(() => assertChangeAllowed(sub(now), price(1, 1), price(1, 1))).toThrow(/already on that price/);
        expect(() => assertChangeAllowed(sub(now), price(1, 1), { ...price(2, 1), currency: 'eur' })).toThrow(/currency/);
        expect(() => assertChangeAllowed(sub(now), { ...price(1, 1), type: 'prepaid' }, price(2, 1))).toThrow(/recurring/);
    });
});
