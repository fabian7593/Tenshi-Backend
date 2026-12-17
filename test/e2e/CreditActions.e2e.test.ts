import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { CreditActionPrice } from '@TenshiJS/entity/CreditActionPrice';
import { creditService } from '@TenshiJS/credits/CreditService';
import { userOwner } from '@TenshiJS/credits/CreditOwner';
import { creditActionPrices } from '@TenshiJS/credits/CreditActions';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    2.1p.2 end to end (single mode): the price in credits of any action. The start added the sample action product_description; a person sees
    what each active action costs (GET /me/credits/prices); POST /examples/credits/product-description answers 402 without enough credits and
    charges the price when it ends well (the ledger says which action); the platform edits the price (403 for a client, always
    audited) and the next charge uses it; an action it turned off is free and is no longer listed. It restores the price it
    edited and only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: the module credits is on in this process
config.MODULES.credits = true;
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = ['spender', 'client'];

describeWithDb('e2e: credits for any action (prices, spendCredits, 402, the platform edits the price)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    let original: CreditActionPrice;
    let keySequence = 0;

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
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
        // The start seeded the sample action: what it is now is restored at the end
        original = await ds.getRepository(CreditActionPrice).findOneByOrFail({ code: 'product_description' });
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        if (original) {
            await ds.getRepository(CreditActionPrice).update({ id: original.id },
                { credits: original.credits, name: original.name, description: original.description, is_active: original.is_active });
            await creditActionPrices().invalidate();
        }
        const userIds = Object.values(ids);
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: In(userIds) } })).map(w => w.id);
        if (wallets.length > 0) {
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditReservation).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt), action: 'credit_action_price.updated' });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ? AND user_id IN (?)', [startedAt, userIds]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    const give = (who: string, amount: number) => creditService().grant(userOwner(ids[who]), {
        type: 'grant', credits: amount, reason: 'test', reference: null, key: `${run}-key-${++keySequence}`, expiresAt: null, paymentId: null, createdBy: null,
    });
    const myCredits = async (who: string) => (await api().get('/me/credits').set(as(who))).body.data;
    /** The charge runs when the answer ended: waits until nothing is held. */
    const settled = async (who: string) => {
        for (let attempt = 0; attempt < 100; attempt++) {
            const credits = await myCredits(who);
            if (credits.reserved === 0) return credits;
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        throw new Error('the reservation was never closed');
    };
    const describeNow = (who: string) => api().post('/examples/credits/product-description').set(as(who));

    it('the price list shows the active actions, and the sample route charges product_description (402 without enough credits)', async () => {
        const listed = (await api().get('/me/credits/prices').set(as('spender'))).body.data;
        if (original.is_active) expect(listed).toContainEqual({ code: 'product_description', name: original.name, description: original.description, credits: original.credits });
        // A known price for the rest of the suite
        const row = (await api().get('/credit_action_price/get_all').set(as('admin'))).body.data.find((item: any) => item.code === 'product_description');
        expect(row).toEqual(expect.objectContaining({ id: original.id, declared: true }));
        expect((await api().put(`/credit_action_price/edit?id=${original.id}`).set(as('admin')).send({ credits: 5, is_active: true })).status).toBe(200);

        const refused = await describeNow('spender');
        expect(refused.status).toBe(402);
        expect(refused.body.data).toEqual({ reason: 'insufficient_credits', action: 'product_description', credits: 5, available: 0 });
        await give('spender', 2);
        expect((await describeNow('spender')).body.data).toEqual({ reason: 'insufficient_credits', action: 'product_description', credits: 5, available: 2 });

        await give('spender', 10);
        const done = await describeNow('spender');
        expect(done.status).toBe(200);
        expect(done.body.data).toEqual({ done: true, action: 'product_description', credits: 5 });
        expect(await settled('spender')).toEqual(expect.objectContaining({ balance: 7, reserved: 0, available: 7 }));
        const history = (await api().get('/me/credits/history').set(as('spender'))).body.data.rows;
        expect(history.find((entry: any) => entry.type === 'consume')).toEqual(expect.objectContaining({ amount: -5, action: 'product_description', reference: 'action:product_description' }));
        expect(history.find((entry: any) => entry.type === 'grant').action).toBeNull();
    });

    it('the platform edits the price (403 for a client, audited) and the next charge uses it; turned off it is free and not listed', async () => {
        const path = `/credit_action_price/edit?id=${original.id}`;
        expect((await api().get('/credit_action_price/get_all').set(as('client'))).status).toBe(403);
        expect((await api().put(path).set(as('client')).send({ credits: 1 })).status).toBe(403);
        expect((await api().put(path).set(as('admin')).send({ code: 'other' })).status).toBe(400);
        expect((await api().put(path).set(as('admin')).send({})).status).toBe(400);
        expect((await api().put(path).set(as('admin')).send({ credits: -1 })).status).toBe(400);
        expect((await api().get('/credit_action_price/get?id=999999999').set(as('admin'))).status).toBe(404);

        const edited = await api().put(path).set(as('admin')).send({ credits: 3, name: 'Describe a product' });
        expect(edited.status).toBe(200);
        expect(edited.body.data).toEqual(expect.objectContaining({ code: 'product_description', credits: 3, name: 'Describe a product', is_active: true, declared: true }));
        expect((await api().get(`/credit_action_price/get?id=${original.id}`).set(as('admin'))).body.data.credits).toBe(3);
        expect((await api().get('/me/credits/prices').set(as('client'))).body.data).toContainEqual(expect.objectContaining({ code: 'product_description', name: 'Describe a product', credits: 3 }));

        await give('client', 10);
        expect((await describeNow('client')).body.data).toEqual({ done: true, action: 'product_description', credits: 3 });
        expect((await settled('client')).available).toBe(7);

        expect((await api().put(path).set(as('admin')).send({ is_active: false })).status).toBe(200);
        expect((await api().get('/me/credits/prices').set(as('client'))).body.data.some((item: any) => item.code === 'product_description')).toBe(false);
        expect((await describeNow('client')).body.data).toEqual({ done: true, action: 'product_description', credits: 0 });
        expect(await settled('client')).toEqual(expect.objectContaining({ balance: 7, available: 7 }));

        const audited = await (await Database.getInstance()).getRepository(AuditLog)
            .find({ where: { created_date: MoreThanOrEqual(startedAt), action: 'credit_action_price.updated' } });
        expect(audited.length).toBeGreaterThanOrEqual(3);
    });
});
