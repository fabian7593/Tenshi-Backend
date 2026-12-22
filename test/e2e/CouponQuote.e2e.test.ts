import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { Coupon } from '@TenshiJS/entity/Coupon';
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { CreditPack } from '@TenshiJS/entity/CreditPack';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { FakeProvider as FakeAI } from '@TenshiJS/ai/providers/FakeProvider';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf } from '../support/billing';

/*
    GET /me/coupons/quote (single mode): what a coupon would do to the first charge of a price or a pack of credits, with no side
    effect. Every refusal has its reason (not_found 404; not_redeemable, limit_reached, not_applicable 409), redeemed_count never
    changes, a pack that is bought afterwards with the redeemed coupon is charged what the quote said, and the route has its own
    rate limit per user (30 per minute, shared with redeem). The multi-tenant permission is in BillingDetailsMulti.e2e.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: the module credits is on in this process
config.MODULES.credits = true;
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = ['quoter', 'buyer', 'spammer'];

describeWithDb('e2e: coupon quote (reasons, no side effect, packs, rate limit)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const created: { plans: number[]; coupons: number[]; packs: number[] } = { plans: [], coupons: [], packs: [] };
    let priceId = 0;
    let otherPriceId = 0;
    let packId = 0;
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const code = (name: string) => `${name}${run}`.toUpperCase();

    const quote = (who: string, query: string) => api().get(`/me/coupons/quote?${query}`).set(as(who));
    const addCoupon = async (name: string, extra: Record<string, unknown>) => {
        const added = await api().post('/coupon/add').set(as('admin')).send({ code: code(name), name, discount_type: 'percent', percent_off: 10, ...extra });
        expect(added.status).toBe(200);
        created.coupons.push(added.body.data.id);
        return added.body.data;
    };
    const countOf = async (id: number) => Number((await (await Database.getInstance()).getRepository(Coupon).findOneByOrFail({ id })).redeemed_count);

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.MODULES.ai = true;
        resetAI();
        AIProviderFactory.useProvider(new FakeAI());
        resetRateLimitForTests();
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of PEOPLE) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
        }
        const login = async (email: string, password: string) =>
            (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
        tokens.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        for (const who of PEOPLE) tokens[who] = await login(emailOf(who), PASSWORD);

        for (const [name, amount, currency] of [['quote', 1000, 'USD'], ['quote-other', 2000, 'USD']] as const) {
            const plan = await api().post('/plan/add').set(as('admin')).send({ code: `${name}-${run}`, name: `Plan ${name}` });
            expect(plan.status).toBe(200);
            created.plans.push(plan.body.data.id);
            const price = await api().post('/plan_price/add').set(as('admin')).send({ plan_id: plan.body.data.id, amount, currency, interval: 'month' });
            expect(price.status).toBe(200);
            if (name === 'quote') priceId = price.body.data.id; else otherPriceId = price.body.data.id;
        }
        const pack = await api().post('/credit_pack/add').set(as('admin')).send({ name: `Pack ${run}`, credits: 1000, price: 700, currency: 'USD' });
        expect(pack.status).toBe(200);
        packId = pack.body.data.id;
        created.packs.push(packId);
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: In(userIds) } })).map(w => w.id);
        if (wallets.length > 0) {
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditReservation).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        await deleteBillingRecordsOf(ds, userIds);
        await ds.query('DELETE FROM payments WHERE user_id IN (?)', [userIds]);
        if (created.coupons.length > 0) {
            await ds.query('DELETE FROM coupon_redemptions WHERE coupon_id IN (?)', [created.coupons]);
            await ds.getRepository(Coupon).delete({ id: In(created.coupons) });
        }
        if (created.packs.length > 0) await ds.getRepository(CreditPack).delete({ id: In(created.packs) });
        if (created.plans.length > 0) {
            for (const table of ['plan_credits', 'plan_limits', 'plan_features']) await ds.query(`DELETE FROM ${table} WHERE plan_id IN (?)`, [created.plans]);
            await ds.getRepository(PlanPrice).delete({ plan_id: In(created.plans) });
            await ds.getRepository(Plan).delete({ id: In(created.plans) });
        }
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver', 'event:credits:period-grant']]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        resetAI();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('a percent coupon on a price: the price, the discount, the total and how long it lasts; nothing is counted', async () => {
        const coupon = await addCoupon('ten', { percent_off: 10, duration: 'repeating', duration_periods: 3 });
        const answer = await quote('quoter', `code=${code('ten').toLowerCase()}&price_id=${priceId}`);
        expect(answer.status).toBe(200);
        expect(answer.body.data).toEqual({
            code: code('ten'), currency: 'USD', quantity: null, price: 1000, discount_amount: 100, total: 900,
            discount: { type: 'percent', percent_off: 10, amount_off: null, duration: 'repeating', charges: 3 },
        });
        // Asking again, many times, changes nothing and creates no redemption
        await quote('quoter', `code=${code('ten')}&price_id=${priceId}`);
        expect(await countOf(coupon.id)).toBe(0);
        expect((await api().get('/me/coupons').set(as('quoter'))).body.data).toEqual([]);
    });

    it('an amount coupon, once and forever; an amount in another currency does not apply', async () => {
        await addCoupon('five', { discount_type: 'amount', percent_off: undefined, amount_off: 500, currency: 'USD' });
        expect((await quote('quoter', `code=${code('five')}&price_id=${priceId}`)).body.data).toEqual(expect.objectContaining({
            price: 1000, discount_amount: 500, total: 500, discount: { type: 'amount', percent_off: null, amount_off: 500, duration: 'once', charges: 1 },
        }));
        await addCoupon('forever', { duration: 'forever' });
        expect((await quote('quoter', `code=${code('forever')}&price_id=${otherPriceId}`)).body.data).toEqual(expect.objectContaining({
            price: 2000, discount_amount: 200, total: 1800, discount: expect.objectContaining({ duration: 'forever', charges: null }),
        }));
        // The API makes an amount coupon only in the currency of the project: one in euros is from before the project changed its currency
        const refused = await api().post('/coupon/add').set(as('admin')).send({ code: code('refused'), name: 'refused', discount_type: 'amount', amount_off: 500, currency: 'EUR' });
        expect([refused.status, refused.body.data.errors]).toEqual([400, [{ field: 'currency', code: 'invalid', params: { currency: 'USD' } }]]);
        expect((await addCoupon('dollars', { discount_type: 'amount', percent_off: undefined, amount_off: 300 })).currency).toBe('USD');
        const saved = config.PAYMENTS.CURRENCY;
        config.PAYMENTS.CURRENCY = 'EUR';
        try {
            await addCoupon('euros', { discount_type: 'amount', percent_off: undefined, amount_off: 500, currency: 'EUR' });
        } finally {
            config.PAYMENTS.CURRENCY = saved;
        }
        const other = await quote('quoter', `code=${code('euros')}&price_id=${priceId}`);
        expect(other.status).toBe(409);
        expect(other.body.data).toEqual({ reason: 'not_applicable' });
    });

    it('every refusal has its reason and its status', async () => {
        // not_found: no such code, and a deleted coupon
        const missing = await quote('quoter', `code=NOPE${run}&price_id=${priceId}`);
        expect(missing.status).toBe(404);
        expect(missing.body.data).toEqual({ reason: 'not_found' });
        const gone = await addCoupon('gone', {});
        expect((await api().delete(`/coupon/delete?id=${gone.id}`).set(as('admin'))).status).toBe(200);
        expect((await quote('quoter', `code=${code('gone')}&price_id=${priceId}`)).body.data).toEqual({ reason: 'not_found' });

        // not_redeemable: archived, and expired
        const archived = await addCoupon('archived', {});
        expect((await api().post(`/coupon/archive?id=${archived.id}`).set(as('admin')).send({})).status).toBe(200);
        const old = await quote('quoter', `code=${code('archived')}&price_id=${priceId}`);
        expect(old.status).toBe(409);
        expect(old.body.data).toEqual({ reason: 'not_redeemable' });
        const expired = await addCoupon('expired', {});
        await (await Database.getInstance()).query('UPDATE coupons SET expires_at = ? WHERE id = ?', [new Date(Date.now() - 60000), expired.id]);
        expect((await quote('quoter', `code=${code('expired')}&price_id=${priceId}`)).body.data).toEqual({ reason: 'not_redeemable' });

        // limit_reached: no places left, and the owner used it as many times as allowed
        const full = await addCoupon('full', { max_redemptions: 1 });
        expect((await api().post('/me/coupons/redeem').set(as('buyer')).set('Idempotency-Key', newKey()).send({ code: code('full') })).status).toBe(200);
        const nothingLeft = await quote('quoter', `code=${code('full')}&price_id=${priceId}`);
        expect(nothingLeft.status).toBe(409);
        expect(nothingLeft.body.data).toEqual({ reason: 'limit_reached' });
        expect(await countOf(full.id)).toBe(1);
        const mine = await addCoupon('mine', { max_per_owner: 1 });
        expect((await quote('quoter', `code=${code('mine')}&price_id=${priceId}`)).status).toBe(200);
        expect((await api().post('/me/coupons/redeem').set(as('quoter')).set('Idempotency-Key', newKey()).send({ code: code('mine') })).status).toBe(200);
        // Redeemed and not used by a charge yet (a payment that failed leaves it so): the quote is that same coupon
        expect((await quote('quoter', `code=${code('mine')}&price_id=${priceId}`)).body.data).toEqual(expect.objectContaining({ code: code('mine'), discount_amount: 100, total: 900 }));
        // A purchase uses it (a pack of credits: 700 - 10 %); then the owner used it as many times as allowed
        const used = await api().post(`/me/credits/packs/${packId}/purchase`).set(as('quoter')).set('Idempotency-Key', newKey())
            .send({ provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(used.body.data.payment.amount).toBe(630);
        expect((await quote('quoter', `code=${code('mine')}&price_id=${priceId}`)).body.data).toEqual({ reason: 'limit_reached' });
        expect((await quote('buyer', `code=${code('mine')}&price_id=${priceId}`)).status).toBe(200);
        expect(await countOf(mine.id)).toBe(1);

        // not_applicable: a coupon for another plan or price
        await addCoupon('plan', { applies_to_plans: [`quote-other-${run}`] });
        expect((await quote('quoter', `code=${code('plan')}&price_id=${priceId}`)).body.data).toEqual({ reason: 'not_applicable' });
        expect((await quote('quoter', `code=${code('plan')}&price_id=${otherPriceId}`)).status).toBe(200);
        await addCoupon('price', { applies_to_prices: [otherPriceId] });
        expect((await quote('quoter', `code=${code('price')}&price_id=${priceId}`)).status).toBe(409);
    });

    it('bad requests: code and exactly one of price_id or pack_id, a price or a pack that does not exist', async () => {
        expect((await quote('quoter', `price_id=${priceId}`)).status).toBe(400);
        expect((await quote('quoter', `code=${code('ten')}`)).status).toBe(400);
        expect((await quote('quoter', `code=${code('ten')}&price_id=${priceId}&pack_id=${packId}`)).status).toBe(400);
        expect((await quote('quoter', `code=${code('ten')}&price_id=abc`)).status).toBe(400);
        expect((await quote('quoter', `code=${code('ten')}&price_id=999999999`)).status).toBe(400);
        expect((await quote('quoter', `code=${code('ten')}&pack_id=999999999`)).status).toBe(400);
        const noToken = await api().get(`/me/coupons/quote?code=${code('ten')}&price_id=${priceId}`).set('x-api-key', apiKey);
        expect(noToken.status).not.toBe(200);
    });

    it('a pack of credits: the same quote, scoped coupons and a discount that leaves nothing do not apply, and the purchase charges the quote', async () => {
        await addCoupon('packten', { percent_off: 10 });
        const quoted = await quote('spammer', `code=${code('packten')}&pack_id=${packId}`);
        expect(quoted.status).toBe(200);
        expect(quoted.body.data).toEqual(expect.objectContaining({ price: 700, discount_amount: 70, total: 630, currency: 'USD' }));
        // A coupon limited to plans never applies to a pack; neither does a discount of everything
        expect((await quote('spammer', `code=${code('plan')}&pack_id=${packId}`)).body.data).toEqual({ reason: 'not_applicable' });
        await addCoupon('all', { discount_type: 'amount', percent_off: undefined, amount_off: 700, currency: 'USD' });
        expect((await quote('spammer', `code=${code('all')}&pack_id=${packId}`)).body.data).toEqual({ reason: 'not_applicable' });
        // An inactive pack is not on sale
        const retired = await api().post('/credit_pack/add').set(as('admin')).send({ name: `Old ${run}`, credits: 5, price: 100, currency: 'USD', is_active: false });
        created.packs.push(retired.body.data.id);
        expect((await quote('spammer', `code=${code('packten')}&pack_id=${retired.body.data.id}`)).status).toBe(400);

        // The quote did not redeem anything: the purchase pays the whole pack until the coupon is redeemed
        const plain = await api().post(`/me/credits/packs/${packId}/purchase`).set(as('spammer')).set('Idempotency-Key', newKey())
            .send({ provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(plain.body.data.payment.amount).toBe(700);
        expect((await api().post('/me/coupons/redeem').set(as('spammer')).set('Idempotency-Key', newKey()).send({ code: code('packten') })).status).toBe(200);
        const discounted = await api().post(`/me/credits/packs/${packId}/purchase`).set(as('spammer')).set('Idempotency-Key', newKey())
            .send({ provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(discounted.status).toBe(200);
        expect(discounted.body.data.payment.amount).toBe(quoted.body.data.total);
        expect(discounted.body.data.credits.available).toBe(2000);
    });

    it('the route has its own rate limit per user (30 per minute together with redeem): the 31st answers 429', async () => {
        resetRateLimitForTests();
        const url = `code=${code('ten')}&price_id=${priceId}`;
        for (let attempt = 1; attempt <= 30; attempt++) {
            const answer = await quote('spammer', url);
            if (answer.status !== 200) throw new Error(`Request ${attempt} answered ${answer.status}`);
        }
        const limited = await quote('spammer', url);
        expect(limited.status).toBe(429);
        expect(limited.headers['retry-after']).toBeDefined();
        // Another user still has its budget
        expect((await quote('quoter', url)).status).toBe(200);
    });
});
