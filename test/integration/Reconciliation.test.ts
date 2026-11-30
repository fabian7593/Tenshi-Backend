import { In, Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { Payment } from '@TenshiJS/entity/Payment';
import { Refund } from '@TenshiJS/entity/Refund';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { SubscriptionRepository } from '@TenshiJS/billing/SubscriptionRepository';
import { SubscriptionService } from '@TenshiJS/billing/SubscriptionService';
import { PaymentService } from '@TenshiJS/payments/PaymentService';
import { PaymentMaintenance } from '@TenshiJS/payments/PaymentMaintenance';
import { FakeProvider, FAKE_REFUND_REASONS, FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { PaymentProviderFactory } from '@TenshiJS/payments/PaymentProviderFactory';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf } from '../support/billing';

/*
    B1, "por conciliar": a provider that does the work and then does not answer (timeout) leaves the
    payment or the refund "unknown", never "failed". It counts as pending (no second refund goes over
    what is left), and the reconciliation asks the provider and closes it as done.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const user = (name: string) => `${run}-${name}`;
let keySequence = 0;
const newKey = () => `${run}-key-${++keySequence}`;

describeWithDb('payments and refunds "unknown" until the reconciliation asks the provider', () => {
    let payments: PaymentService;
    let maintenance: PaymentMaintenance;

    beforeAll(async () => {
        await Database.getInstance(applicationEntities(config));
        payments = new PaymentService(undefined, undefined, new SubscriptionService(new SubscriptionRepository()));
        maintenance = new PaymentMaintenance(payments);
        FakeProvider.resetStates();
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const ids = (await ds.getRepository(Payment).find({ where: { user_id: Like(`${run}-%`) }, select: ['id'] })).map(p => p.id);
        if (ids.length > 0) await ds.getRepository(Refund).delete({ payment_id: In(ids) });
        await ds.getRepository(Payment).delete({ user_id: Like(`${run}-%`) });
        await deleteBillingRecordsOf(await Database.getInstance(), `${run}-%`);
        await ds.getRepository(Subscription).delete({ user_id: Like(`${run}-%`) });
        PaymentProviderFactory.reset();
        await Database.closeConnection();
    });

    const pay = (who: string, token: string, key: string = newKey()) => payments.startPayment({
        userId: user(who), customer: { id: user(who), email: null }, amount: 700, currency: 'USD', description: 'pro',
        provider: 'fake', flow: 'direct', purpose: 'subscription', planCode: 'pro', paymentMethodToken: token, idempotencyKey: key,
    });
    const ds = () => Database.getInstance();

    it('a refund done by the provider whose answer is lost stays unknown, blocks a second refund and is closed as done', async () => {
        const paid = (await pay('refund', FAKE_TOKENS.SUCCESS)).payment;
        expect(paid.status).toBe('succeeded');

        // The provider refunds it and then the answer never arrives (a timeout)
        const lost = await payments.refund('admin', paid.id, null, FAKE_REFUND_REASONS.TIMEOUT, undefined, newKey());
        expect(lost.refund).toEqual(expect.objectContaining({ status: 'unknown', failure_reason: 'provider_unavailable', amount: 700 }));
        expect(lost.payment).toEqual(expect.objectContaining({ status: 'succeeded', amount_refunded: 0 }));

        // Another refund with ANOTHER key finds nothing left: the unknown one counts as pending
        await expect(payments.refund('admin', paid.id, null, null, undefined, newKey())).rejects.toThrow(/Nothing is left to refund/);
        await expect(payments.refund('admin', paid.id, 100, null, undefined, newKey())).rejects.toThrow(/Nothing is left to refund/);
        expect(await (await ds()).getRepository(Refund).count({ where: { payment_id: paid.id } })).toBe(1);

        // The reconciliation asks the provider by the idempotency key it got ("refund:<id>"): done
        const result = await maintenance.reconcile();
        expect(result.changed).toBeGreaterThanOrEqual(1);
        const refund = await (await ds()).getRepository(Refund).findOneByOrFail({ id: lost.refund.id });
        expect(refund).toEqual(expect.objectContaining({ status: 'succeeded', failure_reason: null, provider_refund_id: expect.stringMatching(/^fake_re_/) }));
        expect(await (await ds()).getRepository(Payment).findOneByOrFail({ id: paid.id })).toEqual(expect.objectContaining({ status: 'refunded', amount_refunded: 700 }));
        // Running it again changes nothing (the refund is closed)
        await maintenance.reconcile();
        expect((await (await ds()).getRepository(Payment).findOneByOrFail({ id: paid.id })).amount_refunded).toBe(700);
    });

    it('a refund that never reached the provider is freed only after RECONCILE_AFTER_MINUTES; a clear refusal is failed at once', async () => {
        const paid = (await pay('refund2', FAKE_TOKENS.SUCCESS)).payment;
        const refused = payments.refund('admin', paid.id, 100, FAKE_REFUND_REASONS.FAIL, undefined, newKey());
        expect((await refused).refund.status).toBe('failed');

        const lost = await payments.refund('admin', paid.id, 300, FAKE_REFUND_REASONS.UNREACHABLE, undefined, newKey());
        expect(lost.refund.status).toBe('unknown');
        // Still on its way, maybe: the reconciliation leaves it
        await maintenance.reconcile();
        expect((await (await ds()).getRepository(Refund).findOneByOrFail({ id: lost.refund.id })).status).toBe('unknown');
        // Later: not at the provider, so its amount is free again
        await (await ds()).query('UPDATE refunds SET created_date = ? WHERE id = ?', [new Date(Date.now() - (config.PAYMENTS.RECONCILE_AFTER_MINUTES + 1) * 60_000), lost.refund.id]);
        await maintenance.reconcile();
        expect(await (await ds()).getRepository(Refund).findOneByOrFail({ id: lost.refund.id })).toEqual(expect.objectContaining({ status: 'failed', failure_reason: 'not_at_provider' }));
        const rest = await payments.refund('admin', paid.id, null, null, undefined, newKey());
        expect(rest.payment).toEqual(expect.objectContaining({ status: 'refunded', amount_refunded: 700 }));
    });

    it('an admin resolves an open refund by hand (the providers that cannot be asked)', async () => {
        const paid = (await pay('resolve', FAKE_TOKENS.SUCCESS)).payment;
        const lost = await payments.refund('admin', paid.id, 200, FAKE_REFUND_REASONS.UNREACHABLE, undefined, newKey());
        await expect(payments.resolveRefund(paid.id, lost.refund.id, 'maybe', null)).rejects.toThrow(/status must be/);
        await expect(payments.resolveRefund(paid.id, 999999999, 'failed', null)).rejects.toThrow(/does not exist/);
        const resolved = await payments.resolveRefund(paid.id, lost.refund.id, 'succeeded', 'seen in the dashboard');
        expect(resolved).toEqual(expect.objectContaining({ changed: true }));
        expect(resolved.payment).toEqual(expect.objectContaining({ status: 'partially_refunded', amount_refunded: 200 }));
        await expect(payments.resolveRefund(paid.id, lost.refund.id, 'failed', null)).rejects.toThrow(/only an open refund/);
    });

    it('a payment charged by the provider whose answer is lost stays unknown, cannot be canceled nor paid again, and is closed as succeeded', async () => {
        const started = await pay('payment', FAKE_TOKENS.TIMEOUT);
        expect(started.created).toBe(true);
        expect(started.nextAction).toEqual({ type: 'none' });
        expect(started.payment).toEqual(expect.objectContaining({ status: 'unknown', failure_reason: 'provider_unavailable', provider_payment_id: null }));
        // No subscription yet: nobody knows whether it was paid
        expect(await new SubscriptionRepository().currentOf(user('payment'))).toBeNull();

        // The same key answers the same payment; another key is refused while this one is being verified
        const key = `${run}-same`;
        await expect(pay('payment', FAKE_TOKENS.SUCCESS, key)).rejects.toThrow(/being verified/);
        await expect(payments.cancel({ userId: user('payment'), isAdmin: false }, started.payment.id)).rejects.toThrow(/being verified/);
        expect(await (await ds()).getRepository(Payment).count({ where: { user_id: user('payment') } })).toBe(1);

        // The reconciliation finds it at the provider by the idempotency key "payment:<id>": paid
        await maintenance.reconcile();
        const closed = await (await ds()).getRepository(Payment).findOneByOrFail({ id: started.payment.id });
        expect(closed).toEqual(expect.objectContaining({ status: 'succeeded', failure_reason: null, provider_payment_id: expect.stringMatching(/^fake_pay_/) }));
        expect(await new SubscriptionRepository().currentOf(user('payment'))).toEqual(expect.objectContaining({ plan_code: 'pro', status: 'active' }));
        // Known now: a new payment can start
        expect((await pay('payment', FAKE_TOKENS.SUCCESS)).payment.status).toBe('succeeded');
    });

    it('a payment that never reached the provider fails only after RECONCILE_AFTER_MINUTES; a declined one fails at once', async () => {
        await expect(pay('declined', FAKE_TOKENS.DECLINE)).resolves.toEqual(expect.objectContaining({ payment: expect.objectContaining({ status: 'failed' }) }));
        await expect(pay('invalid', 'not-a-token')).rejects.toThrow(/Unknown fake payment token/);
        expect((await (await ds()).getRepository(Payment).findOneByOrFail({ user_id: user('invalid') })).status).toBe('failed');

        const lost = (await pay('lost', FAKE_TOKENS.UNREACHABLE)).payment;
        expect(lost.status).toBe('unknown');
        await maintenance.reconcile();
        expect((await (await ds()).getRepository(Payment).findOneByOrFail({ id: lost.id })).status).toBe('unknown');
        await (await ds()).query('UPDATE payments SET created_date = ? WHERE id = ?', [new Date(Date.now() - (config.PAYMENTS.RECONCILE_AFTER_MINUTES + 1) * 60_000), lost.id]);
        // Never abandoned (only the reconciliation decides an unknown payment): read only, nothing else is touched
        expect((await payments.payments.abandonedBefore(new Date(Date.now() + 1000 * 3_600_000), 100_000)).map(p => p.id)).not.toContain(lost.id);
        await maintenance.reconcile();
        expect(await (await ds()).getRepository(Payment).findOneByOrFail({ id: lost.id })).toEqual(expect.objectContaining({ status: 'failed', failure_reason: 'not_at_provider' }));
    });
});
