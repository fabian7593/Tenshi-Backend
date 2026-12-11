import { buysNextPeriod, paymentEffect } from '@TenshiJS/billing/PaymentEffect';

/*
    What a payment of a plan does to the subscription its owner has when the money comes in (PaymentEffect.ts): it starts one, renews it, replaces
    it, or comes too late and is a credit. The numbers of each case are in test/e2e/MoneyLatePayments and test/e2e/MoneyFormsAndRefunds.
*/

const DAY = 24 * 60 * 60 * 1000;
const price = (id: number, amount: number, fields: Record<string, unknown> = {}): any => ({ id, planId: 1, type: 'recurring', amount, currency: 'USD', perSeat: false, ...fields });
const basic = price(1, 1000);
const pro = price(2, 3000);
const proYear = price(3, 30000);
const proLife = price(4, 90000, { type: 'lifetime' });
const team = price(5, 700, { perSeat: true });
const lengthOf = (item: any) => (item.id === 3 ? 365 : 30) * DAY;
const current = (fields: Record<string, unknown> = {}): any => ({ id: 9, plan_code: 'pro', price_id: 2, quantity: null, status: 'active', complimentary: false, scheduled_price_id: null, scheduled_quantity: null, ...fields });
const purchase = (plan: string): any => ({ purpose: 'subscription', plan_code: plan, subscription_id: null });
const renewal = (plan: string): any => ({ purpose: 'renewal', plan_code: plan, subscription_id: 9 });

describe('what a payment does when it arrives', () => {
    const cases: Array<[string, string, Parameters<typeof paymentEffect>]> = [
        ['starts', 'nothing is running', [purchase('pro'), null, null, { price: pro, quantity: null }, false, lengthOf]],
        ['renews', 'a renewal of what it has', [renewal('pro'), current(), pro, { price: pro, quantity: null }, true, lengthOf]],
        ['renews', 'the same price bought again', [purchase('pro'), current(), pro, { price: pro, quantity: null }, true, lengthOf]],
        ['renews', 'a renewal at the price of the downgrade that waits', [renewal('basic'), current({ scheduled_price_id: 1 }), pro, { price: basic, quantity: null }, true, lengthOf]],
        ['late', 'a renewal of the plan it had before it went up', [renewal('basic'), current(), pro, { price: basic, quantity: null }, true, lengthOf]],
        ['late', 'a renewal with the seats it had before more were added', [renewal('pro'), current({ price_id: 5, quantity: 10 }), team, { price: team, quantity: 2 }, true, lengthOf]],
        ['late', 'the same plan at another price, asked before it changed to the one it has', [purchase('pro'), current(), pro, { price: proYear, quantity: null }, true, lengthOf]],
        ['late', 'a smaller plan, asked before it went up', [purchase('basic'), current(), pro, { price: basic, quantity: null }, true, lengthOf]],
        ['replaces', 'another way to pay the same plan, asked now', [purchase('pro'), current(), pro, { price: proYear, quantity: null }, false, lengthOf]],
        ['replaces', 'a smaller plan, asked now', [purchase('basic'), current(), pro, { price: basic, quantity: null }, false, lengthOf]],
        ['replaces', 'a bigger plan, asked before', [purchase('pro'), current({ plan_code: 'basic', price_id: 1 }), basic, { price: pro, quantity: null }, true, lengthOf]],
        ['replaces', 'a purchase on top of a gift', [purchase('pro'), current({ complimentary: true }), pro, { price: pro, quantity: null }, false, lengthOf]],
        ['late', 'a renewal when the platform gave a plan', [renewal('pro'), current({ complimentary: true }), pro, { price: pro, quantity: null }, true, lengthOf]],
        ['renews', 'another price of the plan on free trial', [purchase('pro'), current({ status: 'trialing' }), pro, { price: proYear, quantity: null }, false, lengthOf]],
        ['late', 'a plan it already has for life', [purchase('pro'), current({ price_id: 4 }), proLife, { price: proLife, quantity: null }, false, lengthOf]],
    ];
    it.each(cases)('%s: %s', (expected, _when, args) => {
        expect(paymentEffect(...args)).toBe(expected);
    });

    it('buying pays the next period only at the price it has (or any of the plan on trial), never on a gift nor on a plan for life', () => {
        expect(buysNextPeriod(current(), pro, 'pro', pro)).toBe(true);
        expect(buysNextPeriod(current({ status: 'trialing' }), pro, 'pro', proYear)).toBe(true);
        expect(buysNextPeriod(current(), pro, 'pro', proYear)).toBe(false);
        expect(buysNextPeriod(current(), pro, 'basic', basic)).toBe(false);
        expect(buysNextPeriod(current({ complimentary: true }), pro, 'pro', pro)).toBe(false);
        expect(buysNextPeriod(current({ price_id: 4 }), proLife, 'pro', proLife)).toBe(false);
        expect(buysNextPeriod(null, null, 'pro', pro)).toBe(false);
    });
});
