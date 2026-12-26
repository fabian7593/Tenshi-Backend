import ConfigManager from '@TenshiJS/config/ConfigManager';
import { MAX_SEATS, MAX_SEAT_AMOUNT, chargedSeats, isSeatQuantity, limitsWithSeats, periodTotal, seatPricingAvailable } from '@TenshiJS/billing/SeatPricing';
import { couponDiscount } from '@TenshiJS/billing/CouponService';
import { parsePriceBody } from '@TenshiJS/builtin/billing/validations/PlanValidations';
import { Coupon } from '@TenshiJS/entity/Coupon';
import { extractText } from '@TenshiJS/extraction/TextExtractor';
import { receiptPdf } from '@TenshiJS/payments/ReceiptPdf';
import { ReceiptLineKind, ReceiptView, receiptLineText } from '@TenshiJS/payments/Receipts';
import { runDoctor } from '@TenshiJS/persistance/Doctor';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';

/*
    2.1r without a database: the one function that says what a period costs (amount x seats), the coupon over that total, when a price
    can be per seat, what its receipt line says in the five languages and what the doctor says of a price that cannot be sold.
*/

const config = ConfigManager.getInstance().getConfig();
const seatsBefore = config.TENANCY.SEATS;
afterEach(() => {
    config.TENANCY.SEATS = seatsBefore;
    setTenancyModeForTests(null);
});

describe('periodTotal: what one whole period costs', () => {
    const team = { amount: 700, perSeat: true };
    const pro = { amount: 2000, perSeat: false };

    it('is amount x seats for a per-seat price and the amount for the others, whatever the quantity says', () => {
        expect(periodTotal(team, 5)).toBe(3500);
        expect(periodTotal(team, 1)).toBe(700);
        expect(periodTotal(pro, null)).toBe(2000);
        expect(periodTotal(pro, 5)).toBe(2000);
    });

    it('a per-seat price always charges one seat at least', () => {
        for (const quantity of [null, undefined, 0, -3]) expect(periodTotal(team, quantity)).toBe(700);
        expect(chargedSeats(team, null)).toBe(1);
        expect(chargedSeats(pro, 5)).toBeNull();
        expect(chargedSeats(null, 5)).toBeNull();
    });

    it('is exact at the largest price and number of seats, and refuses a total that would not be', () => {
        expect(Number.isSafeInteger(periodTotal({ amount: MAX_SEAT_AMOUNT, perSeat: true }, MAX_SEATS))).toBe(true);
        expect(() => periodTotal({ amount: Number.MAX_SAFE_INTEGER, perSeat: true }, 2)).toThrow(RangeError);
    });

    it('a number of seats is a whole number from 1', () => {
        for (const quantity of [1, 5, MAX_SEATS]) expect(isSeatQuantity(quantity)).toBe(true);
        for (const quantity of [0, -1, 1.5, MAX_SEATS + 1, '5', null, NaN]) expect(isSeatQuantity(quantity)).toBe(false);
    });

    it('the seats take the place of the limit of members, and the other limits stay', () => {
        expect(limitsWithSeats({ members: 10, projects: 3 }, 5)).toEqual({ members: 5, projects: 3 });
        expect(limitsWithSeats({ projects: 3 }, 5)).toEqual({ members: 5, projects: 3 });
        expect(limitsWithSeats({ members: 10 }, null)).toEqual({ members: 10 });
    });
});

describe('a coupon on a per-seat price', () => {
    const coupon = (extra: Record<string, unknown>) => Object.assign(new Coupon(), { discount_type: 'percent', percent_off: null, amount_off: null, currency: null, ...extra });

    it('is taken off once over the total: a percent is of the total and an amount is not repeated per seat', () => {
        const total = periodTotal({ amount: 333, perSeat: true }, 7);
        // 10 % of 23.31 is 2.33; of one seat (0.33) times 7 it would be 2.31
        expect(couponDiscount(coupon({ percent_off: 10 }), total, 'USD')).toBe(233);
        expect(couponDiscount(coupon({ discount_type: 'amount', amount_off: 500, currency: 'USD' }), total, 'USD')).toBe(500);
    });
});

describe('a price can be per seat only where seats exist', () => {
    const body = (extra: Record<string, unknown> = {}) => ({ plan_id: 2, amount: 700, currency: 'USD', interval: 'month', per_seat: true, ...extra });
    const fieldsOf = (work: () => unknown): string[] => {
        try { work(); } catch (error: any) { return (error.fieldErrors ?? []).map((item: { field: string; code: string }) => `${item.field}:${item.code}`); }
        return [];
    };

    it('in multi-tenant mode with TENANCY.SEATS on', () => {
        setTenancyModeForTests('multi');
        config.TENANCY.SEATS = true;
        expect(seatPricingAvailable()).toBe(true);
        expect(parsePriceBody(body(), true)).toEqual(expect.objectContaining({ perSeat: true, amount: 700 }));
        expect(parsePriceBody(body({ per_seat: undefined }), true).perSeat).toBe(false);
        expect(fieldsOf(() => parsePriceBody(body({ per_seat: 'yes' }), true))).toEqual(['per_seat:invalid']);
        expect(fieldsOf(() => parsePriceBody(body({ type: 'lifetime', interval: undefined }), true))).toEqual(['per_seat:invalid']);
        expect(fieldsOf(() => parsePriceBody(body({ amount: MAX_SEAT_AMOUNT + 1 }), true))).toEqual(['amount:out_of_range']);
    });

    it('never in single mode nor with the seats off', () => {
        config.TENANCY.SEATS = true;
        setTenancyModeForTests('single');
        expect(seatPricingAvailable()).toBe(false);
        expect(fieldsOf(() => parsePriceBody(body(), true))).toEqual(['per_seat:invalid']);
        setTenancyModeForTests('multi');
        config.TENANCY.SEATS = false;
        expect(seatPricingAvailable()).toBe(false);
        expect(fieldsOf(() => parsePriceBody(body(), true))).toEqual(['per_seat:invalid']);
    });

    it('the doctor says when a per-seat price is on sale and seats are off', async () => {
        const database = (prices: number) => ({ options: { type: 'mariadb' }, query: async (sql: string, params: unknown[] = []) =>
            params[0] === 'plan_prices' ? [{ n: 1 }] : sql.includes('plan_prices') ? [{ n: prices }] : [{ total: 0, n: 0 }] }) as any;
        const seatFinding = async (prices: number) => (await runDoctor(database(prices))).find(finding => finding.check === 'seat-prices');
        setTenancyModeForTests('multi');
        config.TENANCY.SEATS = true;
        expect(await seatFinding(0)).toEqual(expect.objectContaining({ level: 'ok', message: 'no price is sold per seat' }));
        expect(await seatFinding(2)).toEqual(expect.objectContaining({ level: 'ok' }));
        config.TENANCY.SEATS = false;
        expect(await seatFinding(2)).toEqual(expect.objectContaining({ level: 'note', message: expect.stringContaining('TENANCY.SEATS true') }));
    });
});

describe('the receipt of a per-seat price', () => {
    const seats = (count: number, unitAmount = 700, currency = 'USD') => ({ seats: { count, unitAmount, currency } });
    const plan = (extra: object): ReceiptLineKind => ({ kind: 'plan', name: 'Team', interval: 'month', credits: null, ...extra });
    // Intl writes a no-break space between the code and the number
    const plain = (text: string) => text.replace(/[  ]/g, ' ');

    it('says the seats and the price of one, in the five languages', () => {
        const line = plan(seats(5));
        expect(receiptLineText('en', line)).toBe('Team (monthly): 5 seats × $7.00');
        expect(plain(receiptLineText('es', line))).toBe('Team (mensual): 5 asientos × USD 7.00');
        expect(plain(receiptLineText('pt-BR', line))).toBe('Team (mensal): 5 assentos × US$ 7,00');
        expect(receiptLineText('zh-CN', line)).toBe('Team（月付）：5 个席位 × US$7.00');
        expect(receiptLineText('ja', line)).toBe('Team（月払い）：5 シート × $7.00');
        expect(receiptLineText('en', plan(seats(1)))).toBe('Team (monthly): 1 seat × $7.00');
        expect(plain(receiptLineText('es', plan(seats(1))))).toBe('Team (mensual): 1 asiento × USD 7.00');
        // A plan that is not per seat says what it always said
        expect(receiptLineText('en', plan({}))).toBe('Team (monthly)');
    });

    it('a change of seats says the new seats and that it is prorated', () => {
        const change: ReceiptLineKind = { kind: 'change', name: 'Team', interval: null, credits: null, ...seats(5) };
        expect(receiptLineText('en', change)).toBe('Change to Team: 5 seats × $7.00 (prorated)');
        expect(plain(receiptLineText('es', change))).toBe('Cambio a Team: 5 asientos × USD 7.00 (proporcional)');
    });

    it('seats added in the middle of a period say how many were added and until when they are paid, in the five languages', () => {
        const added = (count: number): ReceiptLineKind => ({ kind: 'change', name: 'Team', interval: null, credits: null, ...seats(count), seatsUntil: '2027-01-15T12:00:00.000Z' });
        expect(receiptLineText('en', added(2))).toBe('Team: 2 added seats × $7.00, until January 15, 2027 (prorated)');
        expect(receiptLineText('en', added(1))).toBe('Team: 1 added seat × $7.00, until January 15, 2027 (prorated)');
        expect(plain(receiptLineText('es', added(2)))).toBe('Team: 2 asientos agregados × USD 7.00, hasta el 15 de enero de 2027 (proporcional)');
        expect(plain(receiptLineText('pt-BR', added(2)))).toBe('Team: 2 assentos adicionados × US$ 7,00, até 15 de janeiro de 2027 (proporcional)');
        expect(receiptLineText('zh-CN', added(2))).toBe('Team：新增 2 个席位 × US$7.00，有效期至 2027年1月15日（按比例计费）');
        expect(receiptLineText('ja', added(2))).toBe('Team：追加 2 シート × $7.00、2027年1月15日まで（日割り）');
    });

    it('the PDF has the line, the quantity and the total; a sign its font does not have goes as the code of the currency', async () => {
        const view = (what: ReceiptLineKind, currency: string, amount: number): ReceiptView => ({
            id: 8, version: 1, number: 'R-2026-000123', issued_at: '2026-03-04T15:00:00.000Z', language: 'en', currency,
            seller: { name: 'Acme Inc.', tax_id: null, address: [], email: null }, buyer: { name: 'Globex', tax_id: null, address: [], email: null },
            lines: [{ description: receiptLineText('en', what), quantity: 5, amount, what }], discount: 0, credit_applied: 0, total: amount,
            payment: { id: 41, reference: 'PAY-7F3K9Q2M', provider: 'fake', provider_payment_id: null, method: null }, refunds: [], refunded_total: 0,
        });
        const dollars = plain((await extractText(await receiptPdf(view(plan(seats(5)), 'USD', 3500)), 'pdf')).text);
        expect(dollars).toContain('Team (monthly): 5 seats × $7.00');
        expect(dollars).toContain('$35.00');
        const won = plain((await extractText(await receiptPdf(view(plan(seats(5, 9000, 'KRW')), 'KRW', 45000)), 'pdf')).text);
        expect(won).toContain('5 seats × KRW 9,000');
        expect(won).not.toContain('?9,000');
    });
});
