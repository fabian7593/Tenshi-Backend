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
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { CreditPack } from '@TenshiJS/entity/CreditPack';
import { AiUsage } from '@TenshiJS/ai/entities/AiUsage';
import { AiConversation } from '@TenshiJS/ai/entities/AiConversation';
import { AiMessage } from '@TenshiJS/ai/entities/AiMessage';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { FakeProvider as FakeAI } from '@TenshiJS/ai/providers/FakeProvider';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';

/*
    in multi-tenant mode: the AI credits are of the ORGANIZATION. Every member of A uses
    and fills the wallet of A; the organization B never sees nor spends them; a member without
    organization.billing cannot buy a pack for its organization. It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant, with the module credits
config.TENANCY.MODE = 'multi';
useDirectAdd();
config.MODULES.credits = true;
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e B2 multi-tenant: the AI credits belong to the organization', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    let packId = 0;
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;

    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.MODULES.ai = true;
        resetAI();
        AIProviderFactory.useProvider(new FakeAI());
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
        expect((await api().post('/organization_member/add').set(as('ownerA')).send({ user_id: ids.memberA })).status).toBe(200);
        await switchTo('memberA', orgs.A);
        const pack = await api().post('/credit_pack/add').set(as('root')).send({ name: `Org pack ${run}`, credits: 200, price: 500, currency: 'USD' });
        expect(pack.status).toBe(200);
        packId = pack.body.data.id;
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const orgIds = Object.values(orgs);
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: In([...orgIds, ...userIds]) } })).map(w => w.id);
        if (wallets.length > 0) {
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditReservation).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        await ds.getRepository(CreditPack).delete({ id: packId });
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        const conversations = await ds.getRepository(AiConversation).find({ where: { user_id: In(userIds) } });
        if (conversations.length > 0) await ds.getRepository(AiMessage).delete({ conversation_id: In(conversations.map(c => c.id)) });
        await ds.getRepository(AiConversation).delete({ user_id: In(userIds) });
        await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
        if (orgIds.length > 0) {
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
        }
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'webhook.deliver']]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        resetAI();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    const credits = async (who: string) => (await api().get('/me/credits').set(as(who))).body.data;

    it('A member of A spends the credits of A; B never sees nor spends them', async () => {
        const adjusted = await api().post(`/credits/wallets/organization/${orgs.A}/adjust`).set(as('root')).set('Idempotency-Key', newKey())
            .send({ amount: 40, reason: 'trial credits' });
        expect(adjusted.status).toBe(200);
        expect(await credits('memberA')).toEqual(expect.objectContaining({ owner: { type: 'organization', id: orgs.A }, available: 40 }));
        expect(await credits('ownerB')).toEqual(expect.objectContaining({ owner: { type: 'organization', id: orgs.B }, available: 0 }));

        expect((await api().post('/ai/chat').set(as('memberA')).send({ message: 'Hello' })).status).toBe(200);
        const afterA = await credits('ownerA');
        expect(afterA.available).toBeLessThan(40);
        expect(afterA.reserved).toBe(0);
        expect((await api().post('/ai/chat').set(as('ownerB')).send({ message: 'Hello' })).status).toBe(402);
        expect((await api().get('/me/credits/history').set(as('ownerB'))).body.data.rows).toEqual([]);
        expect((await api().get('/me/credits/history').set(as('memberA'))).body.data.rows.map((row: any) => row.type)).toEqual(['consume', 'release', 'reserve', 'adjust']);
        // The member has no wallet of its own
        expect((await api().get(`/credits/wallets/user/${ids.memberA}`).set(as('root'))).body.data.available).toBe(0);
    });

    it('a pack is bought for the organization by who has organization.billing (403 for a member)', async () => {
        const buy = (who: string) => api().post(`/me/credits/packs/${packId}/purchase`).set(as(who)).set('Idempotency-Key', newKey())
            .send({ provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect((await buy('memberA')).status).toBe(403);
        const before = (await credits('ownerA')).available;
        const bought = await buy('ownerA');
        expect(bought.status).toBe(200);
        expect(bought.body.data.payment).toEqual(expect.objectContaining({ status: 'succeeded', purpose: 'credit_pack' }));
        expect((await credits('memberA')).available).toBe(before + 200);
        expect((await credits('ownerB')).available).toBe(0);
    });
});
