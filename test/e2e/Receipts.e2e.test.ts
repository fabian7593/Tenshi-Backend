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
import { Payment } from '@TenshiJS/entity/Payment';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { paymentServices } from '@TenshiJS/payments';
import { PendingEvents } from '@TenshiJS/billing/BillingEvents';
import { withTransaction } from '@TenshiJS/persistance/Transaction';
import { extractText } from '@TenshiJS/extraction/TextExtractor';
import { eventBus } from '@TenshiJS/events/EventBus';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';

/*
    Receipts and billing details, end to end (single mode, fake provider):
      - billing details: a partial update with validation, audited with the names of the fields (never the values), per owner;
      - one receipt per succeeded payment (repeated events never issue a second one), numbered <PREFIX><YEAR>-<6 digits> without gaps
        even with payments at the same moment and a transaction that rolls back; a payment of amount 0 has none;
      - the receipt is a snapshot: changing the billing details or the plan afterwards does not change it; a refund adds a note;
      - the PDF (en and es, ñ and ¿ readable), the routes and who may read them (the owner; the platform route needs the PAYMENT role);
      - the e-mail with the PDF attached to the payer and to the billing email, only when PAYMENTS.RECEIPTS.EMAIL is true, and a
        failure of the e-mail never fails the payment;
      - the privacy export and erase.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = ['buyer', 'spanish', 'other', 'conc', 'gone'];

describeWithDb('e2e: billing details and receipts', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const planIds: number[] = [];
    const sent: any[] = [];
    let sendEmail: jest.SpyInstance;
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const savedReceipts = JSON.parse(JSON.stringify(config.PAYMENTS.RECEIPTS));

    const buy = (who: string, planCode: string = `receipts-${run}`) =>
        api().post('/me/subscription').set(as(who)).set('Idempotency-Key', newKey())
            .send({ plan_code: planCode, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
    const waitFor = async (check: () => boolean) => {
        for (let attempt = 0; attempt < 50 && !check(); attempt++) await new Promise(resolve => setTimeout(resolve, 100));
    };
    const receiptsOf = async (who: string) => (await api().get('/me/receipts').set(as(who))).body.data as any[];

    beforeAll(async () => {
        sendEmail = jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async (options: any) => { sent.push(options); return true; });
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of PEOPLE) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Peña ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true, language: who === 'spanish' ? 'es' : 'en',
            }));
            ids[who] = String(user.id);
        }
        const login = async (email: string, password: string) =>
            (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
        tokens.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        for (const who of PEOPLE) tokens[who] = await login(emailOf(who), PASSWORD);
        const plan = await api().post('/plan/add').set(as('admin')).send({ code: `receipts-${run}`, name: 'Plan Básico' });
        planIds.push(plan.body.data.id);
        const price = await api().post('/plan_price/add').set(as('admin')).send({ plan_id: plan.body.data.id, amount: 1000, currency: 'USD', interval: 'month' });
        expect(price.status).toBe(200);
        Object.assign(config.PAYMENTS.RECEIPTS, { EMAIL: true, PREFIX: 'R-' });
        Object.assign(config.PAYMENTS.RECEIPTS.SELLER, { LEGAL_NAME: 'Acme Ñandú S.A.', TAX_ID: '3-101-123456', ADDRESS: 'Calle 1\nSan José, CR', EMAIL: 'billing@acme.example', LOGO_PATH: '' });
    });

    afterAll(async () => {
        Object.assign(config.PAYMENTS.RECEIPTS, savedReceipts);
        await eventBus.drain();
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        await deleteBillingRecordsOf(ds, userIds);
        const paymentIds = (await ds.getRepository(Payment).find({ where: { user_id: In([...userIds, 'anonymous']) }, select: ['id'] })).map(row => row.id);
        await ds.query('DELETE FROM receipts WHERE user_id IN (?) OR owner_id IN (?)', [userIds, userIds]);
        await ds.query("DELETE FROM receipts WHERE payment_id IN (SELECT id FROM payments WHERE idempotency_key LIKE ?)", [`${run}-%`]);
        if (paymentIds.length > 0) await ds.query('DELETE FROM refunds WHERE payment_id IN (?)', [paymentIds]);
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await ds.query('DELETE FROM payments WHERE idempotency_key LIKE ?', [`%${run}%`]);
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        await ds.query('DELETE FROM billing_details WHERE owner_id IN (?)', [userIds]);
        await ds.query('DELETE FROM plan_features WHERE plan_id IN (?)', [planIds]);
        await ds.query('DELETE FROM plan_credits WHERE plan_id IN (?)', [planIds]);
        await ds.getRepository(PlanPrice).delete({ plan_id: In(planIds) });
        await ds.getRepository(Plan).delete({ id: In(planIds) });
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver']]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: Like('deleted-%@deleted.invalid'), created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    //*************************************** */
    //   Billing details
    //*************************************** */

    it('billing details: empty at first, a partial update keeps the other fields, the values are cleaned and the owner is the only one who sees them', async () => {
        const empty = await api().get('/me/billing_details').set(as('buyer'));
        expect(empty.status).toBe(200);
        expect(empty.body.data).toEqual({
            legal_name: null, tax_id: null, address_line1: null, address_line2: null, city: null, state: null, postal_code: null, country: null, email: null, updated_date: null,
        });

        const saved = await api().put('/me/billing_details').set(as('buyer')).send({
            legal_name: '  Compañía Peña ¿Sí?  ', tax_id: 'B-123', address_line1: 'Avenida Ñandú 5', city: 'Madrid', postal_code: '28001', country: 'es',
            email: 'Cuentas@Pena.Example', ignored_field: 'x',
        });
        expect(saved.status).toBe(200);
        expect(saved.body.data).toEqual(expect.objectContaining({
            legal_name: 'Compañía Peña ¿Sí?', tax_id: 'B-123', address_line1: 'Avenida Ñandú 5', city: 'Madrid', postal_code: '28001', country: 'ES', email: 'cuentas@pena.example',
            address_line2: null, state: null, updated_date: expect.any(String),
        }));
        // A second update changes only what it sends; "" clears a field
        const again = await api().put('/me/billing_details').set(as('buyer')).send({ city: 'Sevilla', tax_id: '' });
        expect(again.body.data).toEqual(expect.objectContaining({ city: 'Sevilla', tax_id: null, legal_name: 'Compañía Peña ¿Sí?', country: 'ES' }));
        expect((await api().get('/me/billing_details').set(as('buyer'))).body.data.city).toBe('Sevilla');
        // Another user starts from nothing
        expect((await api().get('/me/billing_details').set(as('other'))).body.data.legal_name).toBeNull();
    });

    it('billing details: invalid values answer 400 with the field and a stable code, and change nothing', async () => {
        const bad = await api().put('/me/billing_details').set(as('buyer')).send({ country: 'ZZ', email: 'not-an-email', legal_name: 'x'.repeat(201), tax_id: 12 });
        expect(bad.status).toBe(400);
        const errors = bad.body.data.errors as Array<{ field: string; code: string }>;
        expect(errors).toEqual(expect.arrayContaining([
            expect.objectContaining({ field: 'country', code: 'invalid' }), expect.objectContaining({ field: 'email', code: 'format' }),
            expect.objectContaining({ field: 'legal_name', code: 'too_long' }), expect.objectContaining({ field: 'tax_id', code: 'invalid' }),
        ]));
        expect((await api().get('/me/billing_details').set(as('buyer'))).body.data.city).toBe('Sevilla');
        expect((await api().put('/me/billing_details').set('x-api-key', apiKey).send({ city: 'x' })).status).toBe(400);
    });

    it('billing details: every change is audited with the names of the fields, never their values', async () => {
        await eventBus.drain();
        const rows = await (await Database.getInstance()).getRepository(AuditLog).find({ where: { action: 'billing_details.updated', created_date: MoreThanOrEqual(startedAt) } });
        expect(rows.length).toBeGreaterThanOrEqual(2);
        const text = JSON.stringify(rows.map(row => row.changes));
        expect(text).toContain('legal_name');
        expect(text).not.toContain('Sevilla');
        expect(text).not.toContain('B-123');
        expect(text).not.toContain('cuentas@pena.example');
    });

    //*************************************** */
    //   Receipts
    //*************************************** */

    let receipt: any;
    let paymentId: number;

    it('a succeeded payment has one receipt: number, seller, buyer (the billing details of that moment), lines and total', async () => {
        const bought = await buy('buyer');
        expect(bought.body.data.payment.status).toBe('succeeded');
        paymentId = bought.body.data.payment.id;
        const list = await receiptsOf('buyer');
        expect(list).toHaveLength(1);
        expect(list[0]).toEqual(expect.objectContaining({ payment_id: paymentId, currency: 'USD', total: 1000, total_display: '10.00', language: 'en', refunded_total: 0 }));
        expect(list[0].number).toMatch(/^R-\d{4}-\d{6}$/);

        const one = await api().get(`/me/receipts/get?id=${list[0].id}`).set(as('buyer'));
        expect(one.status).toBe(200);
        receipt = one.body.data;
        expect(receipt).toEqual(expect.objectContaining({
            number: list[0].number, total: 1000, discount: 0, credit_applied: 0, refunds: [], refunded_total: 0,
            seller: { name: 'Acme Ñandú S.A.', tax_id: '3-101-123456', address: ['Calle 1', 'San José, CR'], email: 'billing@acme.example' },
            buyer: { name: 'Compañía Peña ¿Sí?', tax_id: null, address: ['Avenida Ñandú 5', '28001 Sevilla', 'ES'], email: 'cuentas@pena.example' },
            lines: [{ description: 'Plan Básico (monthly)', quantity: 1, amount: 1000, amount_display: '10.00' }],
            payment: expect.objectContaining({ id: paymentId, provider: 'fake' }),
        }));
        // Only the owner reads it
        expect((await api().get(`/me/receipts/get?id=${receipt.id}`).set(as('other'))).status).toBe(404);
        expect((await api().get(`/me/receipts/pdf?id=${receipt.id}`).set(as('other'))).status).toBe(404);
        expect(await receiptsOf('other')).toEqual([]);
        expect((await api().get('/me/receipts/get?id=abc').set(as('buyer'))).status).toBe(400);
    });

    it('the same payment never gets a second receipt (the same status again, a repeated event, issuing again)', async () => {
        const { payments } = paymentServices();
        await payments.applyStatus(paymentId, { status: 'succeeded' });
        const row = await payments.payments.findPayment(paymentId) as Payment;
        const events = new PendingEvents();
        const again = await withTransaction(manager => payments.receipts.issueFor(row, manager, events));
        expect(again?.number).toBe(receipt.number);
        expect(events.names()).toEqual([]);
        expect(Number((await (await Database.getInstance()).query('SELECT COUNT(*) AS n FROM receipts WHERE payment_id = ?', [paymentId]))[0].n)).toBe(1);
    });

    it('the receipt is a snapshot: changing the billing details or the plan afterwards does not change it', async () => {
        await api().put('/me/billing_details').set(as('buyer')).send({ legal_name: 'Otro Nombre S.L.', city: 'Bilbao' });
        await api().put(`/plan/update?id=${planIds[0]}`).set(as('admin')).send({ name: 'Plan Renamed' });
        Object.assign(config.PAYMENTS.RECEIPTS.SELLER, { LEGAL_NAME: 'Seller Changed' });
        const same = (await api().get(`/me/receipts/get?id=${receipt.id}`).set(as('buyer'))).body.data;
        expect(same.buyer.name).toBe('Compañía Peña ¿Sí?');
        expect(same.lines[0].description).toBe('Plan Básico (monthly)');
        expect(same.seller.name).toBe('Acme Ñandú S.A.');
        Object.assign(config.PAYMENTS.RECEIPTS.SELLER, { LEGAL_NAME: 'Acme Ñandú S.A.' });
        // The next receipt takes the new details
        const second = await buy('buyer');
        expect(second.body.data.payment.purpose).toBe('renewal');
        const latest = (await receiptsOf('buyer'))[0];
        expect((await api().get(`/me/receipts/get?id=${latest.id}`).set(as('buyer'))).body.data.buyer.name).toBe('Otro Nombre S.L.');
        expect(latest.number).not.toBe(receipt.number);
    });

    it('a payment of amount 0 (the card of a trial) has no receipt', async () => {
        const setup = await paymentServices().payments.startPayment({
            userId: ids.other, customer: { id: ids.other, email: emailOf('other') }, amount: 0, currency: 'USD', description: 'trial', provider: 'fake', flow: 'direct',
            purpose: 'trial_setup', planCode: `receipts-${run}`, paymentMethodToken: FAKE_TOKENS.SUCCESS, idempotencyKey: newKey(),
        });
        expect(setup.payment.status).toBe('succeeded');
        expect(await receiptsOf('other')).toEqual([]);
    });

    it('the numbers have no gaps and no repeats with payments at the same moment, and a rolled back payment gives its number back', async () => {
        const { payments } = paymentServices();
        const started = await Promise.all(Array.from({ length: 10 }, () => payments.startPayment({
            userId: ids.conc, customer: { id: ids.conc, email: emailOf('conc') }, amount: 500, currency: 'USD', description: 'one time', provider: 'fake', flow: 'direct',
            purpose: 'one_time', paymentMethodToken: FAKE_TOKENS.SUCCESS, idempotencyKey: newKey(),
        })));
        const ds = await Database.getInstance();
        const numbers: string[] = (await ds.query('SELECT number FROM receipts WHERE payment_id IN (?)', [started.map(item => item.payment.id)])).map((row: any) => row.number);
        expect(numbers).toHaveLength(10);
        expect(new Set(numbers).size).toBe(10);
        const sequence = numbers.map(number => Number(number.split('-').pop())).sort((a, b) => a - b);
        sequence.forEach((value, index) => { if (index > 0) expect(value).toBe(sequence[index - 1] + 1); });

        // A transaction that issues a receipt and then fails: the number is not lost
        const payment = await payments.payments.savePayment({
            reference: `PAY-RB${run}`.slice(0, 40), user_id: ids.conc, amount: 700, currency: 'USD', status: 'succeeded', flow: 'direct', provider: 'fake', provider_payment_id: null,
            idempotency_key: `${run}-rollback`, purpose: 'one_time', amount_refunded: 0, discount_amount: 0, failure_reason: null, next_action: null, metadata: null, succeeded_at: new Date(),
        }) as Payment;
        const counterBefore = (await ds.query('SELECT last_number FROM receipt_counters WHERE prefix = ? ORDER BY year DESC LIMIT 1', ['R-']))[0].last_number;
        await expect(withTransaction(async (manager) => {
            await payments.receipts.issueFor(payment, manager, new PendingEvents());
            throw new Error('the payment failed after the receipt');
        })).rejects.toThrow('after the receipt');
        expect((await ds.query('SELECT last_number FROM receipt_counters WHERE prefix = ? ORDER BY year DESC LIMIT 1', ['R-']))[0].last_number).toBe(counterBefore);
        expect(Number((await ds.query('SELECT COUNT(*) AS n FROM receipts WHERE payment_id = ?', [payment.id]))[0].n)).toBe(0);
        const issued = await withTransaction(manager => payments.receipts.issueFor(payment, manager, new PendingEvents()));
        expect(Number(String(issued?.number).split('-').pop())).toBe(Number(counterBefore) + 1);
    });

    it('a refund shows as a note on the receipt; the number, the lines and the total do not change', async () => {
        const refund = await api().post(`/payments/${paymentId}/refund`).set(as('admin')).set('Idempotency-Key', newKey()).send({ amount: 300, reason: 'requested by the customer' });
        expect(refund.status).toBe(200);
        const after = (await api().get(`/me/receipts/get?id=${receipt.id}`).set(as('buyer'))).body.data;
        expect(after).toEqual(expect.objectContaining({ number: receipt.number, total: 1000, lines: receipt.lines, refunded_total: 300 }));
        expect(after.refunds).toEqual([expect.objectContaining({ amount: 300, amount_display: '3.00', date: expect.any(String) })]);
        expect((await receiptsOf('buyer')).find(item => item.id === receipt.id).refunded_total).toBe(300);
    });

    it('the PDF: application/pdf, attachment named after the number, the text readable with ñ and ¿, and the refund note', async () => {
        const res = await api().get(`/me/receipts/pdf?id=${receipt.id}`).set(as('buyer')).buffer(true).parse((response, done) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => chunks.push(chunk));
            response.on('end', () => done(null, Buffer.concat(chunks)));
        });
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toMatch(/^application\/pdf/);
        expect(res.headers['content-disposition']).toBe(`attachment; filename="${receipt.number}.pdf"`);
        const pdf = res.body as Buffer;
        expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
        const { text } = await extractText(pdf, 'pdf');
        expect(text).toContain(receipt.number);
        expect(text).toContain('Compañía Peña ¿Sí?');
        expect(text).toContain('Avenida Ñandú 5');
        expect(text).toContain('Acme Ñandú S.A.');
        expect(text).toContain('Plan Básico (monthly)');
        expect(text).toContain('10.00 USD');
        expect(text).toMatch(/Refunded 3\.00 USD on /);
    });

    it('a user whose language is Spanish gets the receipt, its PDF and its email in Spanish', async () => {
        sent.length = 0;
        const bought = await buy('spanish');
        expect(bought.status).toBe(200);
        const list = await receiptsOf('spanish');
        expect(list[0].language).toBe('es');
        const res = await api().get(`/me/receipts/pdf?id=${list[0].id}`).set(as('spanish')).buffer(true).parse((response, done) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => chunks.push(chunk));
            response.on('end', () => done(null, Buffer.concat(chunks)));
        });
        const { text } = await extractText(res.body as Buffer, 'pdf');
        expect(text).toContain('Recibo');
        expect(text).toContain('Número de recibo');
        expect(text).toContain('Peña spanish');
        await waitFor(() => sent.some(mail => mail.toMail === emailOf('spanish')));
        const mail = sent.find(item => item.toMail === emailOf('spanish'));
        expect(mail.subject).toContain(list[0].number);
        expect(mail.subject).toMatch(/Tu recibo/);
    });

    it('the platform route gives the receipt of any payment to the PAYMENT role only', async () => {
        expect((await api().get(`/payments/${paymentId}/receipt`).set(as('buyer'))).status).toBe(403);
        expect((await api().get(`/payments/${paymentId}/receipt/pdf`).set(as('buyer'))).status).toBe(403);
        const one = await api().get(`/payments/${paymentId}/receipt`).set(as('admin'));
        expect(one.status).toBe(200);
        expect(one.body.data.number).toBe(receipt.number);
        expect((await api().get('/payments/99999999/receipt').set(as('admin'))).status).toBe(404);
        const pdf = await api().get(`/payments/${paymentId}/receipt/pdf`).set(as('admin')).buffer(true).parse((response, done) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => chunks.push(chunk));
            response.on('end', () => done(null, Buffer.concat(chunks)));
        });
        expect(pdf.status).toBe(200);
        expect(pdf.headers['content-type']).toMatch(/^application\/pdf/);
    });

    //*************************************** */
    //   The e-mail
    //*************************************** */

    it('the e-mail carries the PDF and goes to the payer and to the billing email; with EMAIL false nothing is sent; a failure never fails the payment', async () => {
        await api().put('/me/billing_details').set(as('other')).send({ email: `${run}-accounts@example.com`, legal_name: 'Cuentas S.A.' });
        sent.length = 0;
        const bought = await buy('other');
        expect(bought.body.data.payment.status).toBe('succeeded');
        await waitFor(() => sent.filter(mail => String(mail.subject).includes('R-')).length >= 2);
        const mails = sent.filter(mail => String(mail.subject).includes('R-'));
        expect(mails.map(mail => mail.toMail).sort()).toEqual([`${run}-accounts@example.com`, emailOf('other')].sort());
        const number = (await receiptsOf('other'))[0].number;
        for (const mail of mails) {
            expect(mail.attachments).toEqual([expect.objectContaining({ filename: `${number}.pdf`, content: expect.any(Buffer) })]);
            expect((mail.attachments[0].content as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
            expect(mail.subject).toContain(number);
            expect(mail.message).toContain(number);
        }

        // EMAIL false: the receipt exists, nothing is sent
        config.PAYMENTS.RECEIPTS.EMAIL = false;
        sent.length = 0;
        const quiet = await paymentServices().payments.startPayment({
            userId: ids.conc, customer: { id: ids.conc, email: emailOf('conc') }, amount: 500, currency: 'USD', description: 'one time', provider: 'fake', flow: 'direct',
            purpose: 'one_time', paymentMethodToken: FAKE_TOKENS.SUCCESS, idempotencyKey: newKey(),
        });
        await eventBus.drain();
        await new Promise(resolve => setTimeout(resolve, 300));
        expect(quiet.payment.status).toBe('succeeded');
        expect(sent.filter(mail => String(mail.subject).includes('R-'))).toHaveLength(0);
        expect(await (await Database.getInstance()).query('SELECT id FROM receipts WHERE payment_id = ?', [quiet.payment.id])).toHaveLength(1);

        // The email service fails: the payment and the receipt are fine
        config.PAYMENTS.RECEIPTS.EMAIL = true;
        sendEmail.mockImplementation(async () => { throw new Error('smtp is down'); });
        const failing = await paymentServices().payments.startPayment({
            userId: ids.conc, customer: { id: ids.conc, email: emailOf('conc') }, amount: 500, currency: 'USD', description: 'one time', provider: 'fake', flow: 'direct',
            purpose: 'one_time', paymentMethodToken: FAKE_TOKENS.SUCCESS, idempotencyKey: newKey(),
        });
        await eventBus.drain();
        expect(failing.payment.status).toBe('succeeded');
        expect(await (await Database.getInstance()).query('SELECT id FROM receipts WHERE payment_id = ?', [failing.payment.id])).toHaveLength(1);
        sendEmail.mockImplementation(async (options: any) => { sent.push(options); return true; });
    });

    //*************************************** */
    //   Privacy
    //*************************************** */

    it('privacy: the export has the billing details and the receipts; erasing the account keeps the receipt (number, amounts, seller) and forgets the person', async () => {
        await api().put('/me/billing_details').set(as('gone')).send({ legal_name: 'Persona Borrada', tax_id: 'X-9', email: `${run}-gone-billing@example.com` });
        const bought = await buy('gone');
        expect(bought.status).toBe(200);
        const [mine] = await receiptsOf('gone');

        const exported = await api().get('/privacy/export').set(as('gone'));
        expect(exported.status).toBe(200);
        const sections = exported.body.data.sections;
        expect(sections.billing.billing_details).toEqual(expect.objectContaining({ legal_name: 'Persona Borrada', tax_id: 'X-9' }));
        expect(sections.receipts.receipts).toEqual([expect.objectContaining({ number: mine.number, total: 1000, buyer: expect.objectContaining({ name: 'Persona Borrada' }) })]);

        const deleted = await api().delete('/privacy/account').set(as('gone')).send({ password: PASSWORD });
        expect(deleted.status).toBe(200);
        const ds = await Database.getInstance();
        const row = (await ds.query('SELECT * FROM receipts WHERE id = ?', [mine.id]))[0];
        expect(row).toEqual(expect.objectContaining({ number: mine.number, currency: 'USD' }));
        expect(Number(row.total)).toBe(1000);
        expect(row.user_id).not.toBe(ids.gone);
        expect(row.owner_id).not.toBe(ids.gone);
        const snapshot = JSON.parse(row.snapshot);
        expect(snapshot.buyer).toEqual({ name: null, tax_id: null, address: [], email: null });
        expect(snapshot.seller.name).toBe('Acme Ñandú S.A.');
        expect(snapshot.lines).toHaveLength(1);
        expect(JSON.stringify(row)).not.toContain('Persona Borrada');
        expect(Number((await ds.query('SELECT COUNT(*) AS n FROM billing_details WHERE owner_id = ?', [ids.gone]))[0].n)).toBe(0);
    });
});
