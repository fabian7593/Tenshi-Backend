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
import { Payment } from '@TenshiJS/entity/Payment';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { deleteBillingRecordsOf } from '../support/billing';

/*
    in multi-tenant mode: the billing details, the receipts and the coupon quote are of the ORGANIZATION. Every one of them needs
    organization.billing (a member without it gets 403), the organization B never sees the details nor the receipts of A, and the
    receipt of A shows the details of A. It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant
config.TENANCY.MODE = 'multi';
useDirectAdd();

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e multi-tenant: billing details, receipts and coupon quote belong to the organization', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    let couponId = 0;
    let receiptId = 0;
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const couponCode = `QUOTE${run}`.toUpperCase();

    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['ownerA', 'ownerB', 'memberA']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        for (const [who, org] of [['ownerA', 'A'], ['ownerB', 'B']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Org ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
            await switchTo(who, orgs[org]);
        }
        // memberA joins A with the member role (no organization.billing)
        expect((await api().post('/organization_member/add').set(as('ownerA')).send({ user_id: ids.memberA })).status).toBe(200);
        await switchTo('memberA', orgs.A);
        const coupon = await api().post('/coupon/add').set(as('root')).send({ code: couponCode, name: 'Quote coupon', discount_type: 'percent', percent_off: 20 });
        expect(coupon.status).toBe(200);
        couponId = coupon.body.data.id;
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const orgIds = Object.values(orgs);
        await deleteBillingRecordsOf(ds, userIds);
        await ds.query('DELETE FROM receipts WHERE user_id IN (?) OR owner_id IN (?)', [userIds, orgIds.length > 0 ? orgIds : ['']]);
        await ds.query('DELETE FROM billing_details WHERE owner_id IN (?)', [[...userIds, ...orgIds]]);
        await ds.query('DELETE FROM coupon_redemptions WHERE coupon_id = ?', [couponId]);
        await ds.getRepository(Coupon).delete({ id: couponId });
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        if (orgIds.length > 0) {
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
        }
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver']]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('the billing details are of the organization: the owner saves them, every member of A would see A, B starts empty, a member without organization.billing gets 403', async () => {
        const saved = await api().put('/me/billing_details').set(as('ownerA')).send({ legal_name: `Org A ${run} S.A.`, tax_id: 'A-111', city: 'Alajuela', country: 'CR', email: 'billing-a@example.com' });
        expect(saved.status).toBe(200);
        expect(saved.body.data).toEqual(expect.objectContaining({ legal_name: `Org A ${run} S.A.`, tax_id: 'A-111', city: 'Alajuela' }));
        const row = (await (await Database.getInstance()).query('SELECT owner_id FROM billing_details WHERE owner_id IN (?)', [[ids.ownerA, orgs.A]]));
        expect(row.map((item: any) => item.owner_id)).toEqual([orgs.A]);
        expect((await api().get('/me/billing_details').set(as('ownerA'))).body.data.tax_id).toBe('A-111');
        expect((await api().get('/me/billing_details').set(as('ownerB'))).body.data).toEqual(expect.objectContaining({ legal_name: null, tax_id: null }));

        expect((await api().get('/me/billing_details').set(as('memberA'))).status).toBe(403);
        expect((await api().put('/me/billing_details').set(as('memberA')).send({ city: 'Cartago' })).status).toBe(403);
        expect((await api().get('/me/billing_details').set(as('ownerA'))).body.data.city).toBe('Alajuela');
    });

    it('the receipt of a payment of A shows the details of A; B and a member without organization.billing cannot read it', async () => {
        const bought = await api().post('/me/subscription').set(as('ownerA')).set('Idempotency-Key', newKey())
            .send({ plan_code: 'pro', provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(bought.status).toBe(200);
        const list = (await api().get('/me/receipts').set(as('ownerA'))).body.data as any[];
        expect(list).toHaveLength(1);
        receiptId = list[0].id;
        const one = (await api().get(`/me/receipts/get?id=${receiptId}`).set(as('ownerA'))).body.data;
        expect(one.buyer).toEqual(expect.objectContaining({ name: `Org A ${run} S.A.`, tax_id: 'A-111' }));
        expect(one.payment.id).toBe(bought.body.data.payment.id);
        const row = await (await Database.getInstance()).query('SELECT owner_id, organization_id, user_id FROM receipts WHERE id = ?', [receiptId]);
        expect(row[0]).toEqual({ owner_id: orgs.A, organization_id: orgs.A, user_id: ids.ownerA });
        const pdf = await api().get(`/me/receipts/pdf?id=${receiptId}`).set(as('ownerA'));
        expect(pdf.status).toBe(200);
        expect(pdf.headers['content-type']).toMatch(/application\/pdf/);

        // The organization B never sees it, not even by id
        expect((await api().get('/me/receipts').set(as('ownerB'))).body.data).toEqual([]);
        expect((await api().get(`/me/receipts/get?id=${receiptId}`).set(as('ownerB'))).status).toBe(404);
        expect((await api().get(`/me/receipts/pdf?id=${receiptId}`).set(as('ownerB'))).status).toBe(404);
        // A member of A without organization.billing is refused on every receipt route
        expect((await api().get('/me/receipts').set(as('memberA'))).status).toBe(403);
        expect((await api().get(`/me/receipts/get?id=${receiptId}`).set(as('memberA'))).status).toBe(403);
        expect((await api().get(`/me/receipts/pdf?id=${receiptId}`).set(as('memberA'))).status).toBe(403);
    });

    it('a change of the details of A after the payment does not change the receipt that was issued', async () => {
        expect((await api().put('/me/billing_details').set(as('ownerA')).send({ tax_id: 'A-222' })).status).toBe(200);
        const one = (await api().get(`/me/receipts/get?id=${receiptId}`).set(as('ownerA'))).body.data;
        expect(one.buyer.tax_id).toBe('A-111');
    });

    it('the quote of a coupon is of the organization: the owner quotes, a member without organization.billing gets 403, redeeming in A does not use the coupon of B', async () => {
        const plans = (await api().get('/plans').set('x-api-key', apiKey)).body.data.plans as any[];
        const pro = plans.find(plan => plan.code === 'pro');
        const priceId = pro.prices[0].id;
        const url = `/me/coupons/quote?code=${couponCode}&price_id=${priceId}`;
        const quoted = await api().get(url).set(as('ownerA'));
        expect(quoted.status).toBe(200);
        expect(quoted.body.data).toEqual(expect.objectContaining({ code: couponCode, price: pro.prices[0].amount, total: pro.prices[0].amount - quoted.body.data.discount_amount }));
        expect(quoted.body.data.discount_amount).toBeGreaterThan(0);
        expect((await api().get(url).set(as('memberA'))).status).toBe(403);

        expect((await api().post('/me/coupons/redeem').set(as('ownerA')).set('Idempotency-Key', newKey()).send({ code: couponCode })).status).toBe(200);
        // A holds its one redemption (per organization) and no charge used it yet: its quote is that same coupon, with the same numbers. B still can use it
        expect((await api().get(url).set(as('ownerA'))).body.data).toEqual(quoted.body.data);
        expect((await api().get(url).set(as('ownerB'))).status).toBe(200);
        expect((await (await Database.getInstance()).getRepository(Coupon).findOneByOrFail({ id: couponId })).redeemed_count).toBe(1);
    });
});
