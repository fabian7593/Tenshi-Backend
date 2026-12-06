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
import { McpToken } from '@TenshiJS/entity/McpToken';
import { AiUsage } from '@TenshiJS/ai/entities/AiUsage';
import { AiConversation } from '@TenshiJS/ai/entities/AiConversation';
import { AiMessage } from '@TenshiJS/ai/entities/AiMessage';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { FakeProvider as FakeAI } from '@TenshiJS/ai/providers/FakeProvider';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetMcpCatalog } from '@TenshiJS/mcp/server/McpCatalog';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';

/*
    in multi-tenant mode: an MCP token works in the organization it was created in. The same
    user, with a token of another organization, does not see the data of the first one (the tenant of the
    route comes from the token, never from the client); leaving an organization stops its token there.
    It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant, with the module mcp
config.TENANCY.MODE = 'multi';
useDirectAdd();
config.MODULES.mcp = true;
config.MCP.SERVER.RATE_LIMIT.ENABLED = false;
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e F2c multi-tenant: an MCP token works in its organization only', () => {
    let app: Express;
    const api = () => request(app);
    const jwts: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const mcpTokens: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${jwts[who]}`, 'x-api-key': apiKey });
    let sequence = 0;
    const call = async (token: string, name: string, args: Record<string, unknown>) => (await api().post('/mcp').set({ authorization: `Bearer ${token}` })
        .send({ jsonrpc: '2.0', id: ++sequence, method: 'tools/call', params: { name, arguments: args } }));

    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        jwts[who] = res.body.data.access_token;
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.MODULES.ai = true;
        resetAI();
        resetMcpCatalog();
        AIProviderFactory.useProvider(new FakeAI());
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['ownerA', 'ownerB', 'member']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            jwts[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        for (const [who, org] of [['ownerA', 'A'], ['ownerB', 'B']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Org ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
            await switchTo(who, orgs[org]);
            expect((await api().post('/organization_member/add').set(as(who)).send({ user_id: ids.member })).status).toBe(200);
        }
        // The member creates one token in each organization
        for (const org of ['A', 'B']) {
            await switchTo('member', orgs[org]);
            const res = await api().post('/mcp/tokens').set(as('member')).send({ name: `In ${org}` });
            expect(res.status).toBe(200);
            expect(res.body.data.organization_id).toBe(orgs[org]);
            mcpTokens[org] = res.body.data.token;
        }
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const orgIds = Object.values(orgs);
        await ds.getRepository(McpToken).delete({ user_id: In(userIds) });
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
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        config.MCP.SERVER.RATE_LIMIT.ENABLED = true;
        resetAI();
        resetRateLimitForTests();
        resetMcpCatalog();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('the same user does not see the data of an organization with the token of another one', async () => {
        const chat = await call(mcpTokens.A, 'ai_chat', { message: 'A secret plan of A' });
        const conversation = JSON.parse(chat.body.result.content[0].text).conversation_id;
        const ds = await Database.getInstance();
        expect((await ds.getRepository(AiConversation).findOneByOrFail({ id: conversation })).tenant_id).toBe(orgs.A);

        const inA = await call(mcpTokens.A, 'ai_get_conversation', { id: conversation });
        expect(inA.body.result.content[0].text).toContain('A secret plan of A');
        const inB = await call(mcpTokens.B, 'ai_get_conversation', { id: conversation });
        expect(inB.body.result.isError).toBe(true);
        expect(inB.body.result.content[0].text).toMatch(/^The route answered 404/);
        expect(inB.body.result.content[0].text).not.toContain('secret plan');
        // Its owner in the other organization does not see it either
        const ownerB = (await api().post('/mcp/tokens').set(as('ownerB')).send({ name: 'Owner of B' })).body.data.token;
        expect((await call(ownerB, 'ai_get_conversation', { id: conversation })).body.result.isError).toBe(true);
    });

    it('leaving an organization stops the token of that organization at once; the other one goes on', async () => {
        const members = await api().get('/organization_member/get_all').set(as('ownerA'));
        const membership = members.body.data.find((row: any) => row.user_id === ids.member);
        expect((await api().delete(`/organization_member/delete?id=${membership.id}`).set(as('ownerA'))).status).toBe(200);
        const stopped = await call(mcpTokens.A, 'ai_chat', { message: 'Hi' });
        expect(stopped.status).toBe(401);
        expect((await call(mcpTokens.B, 'ai_chat', { message: 'Hi' })).body.result.isError).toBeUndefined();
        const failed = await (await Database.getInstance()).getRepository(AuditLog).find({ where: { action: 'mcp.auth_failed', created_date: MoreThanOrEqual(startedAt) } });
        expect(failed.map(item => JSON.parse(item.changes!).reason)).toEqual(['user_inactive']);
    });
});
