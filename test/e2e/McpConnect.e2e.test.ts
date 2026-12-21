import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { McpToken } from '@TenshiJS/entity/McpToken';
import { McpServer } from '@TenshiJS/entity/McpServer';
import { McpOrganizationSetting } from '@TenshiJS/entity/McpOrganizationSetting';
import { AiUsage } from '@TenshiJS/ai/entities/AiUsage';
import { AiConversation } from '@TenshiJS/ai/entities/AiConversation';
import { AiMessage } from '@TenshiJS/ai/entities/AiMessage';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { FakeProvider as FakeAI } from '@TenshiJS/ai/providers/FakeProvider';
import { defineModule } from '@TenshiJS/modules/defineModule';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetMcpCatalog } from '@TenshiJS/mcp/server/McpCatalog';
import { createApp } from '@TenshiJS/app/App';
import { FakeMcpServer } from '../support/FakeMcpServer';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';

/*
    Phase 4 end to end (multi-tenant): "Connect your AI" and "AI tools".

      - REQUIRED: a token made in company A never reads or changes anything of company B, and never does more than
        its person may (a tool of a permission the person does not have is refused);
      - the end date of a token, the list and the revocation of the company of the session, where it was last used;
      - a company turns off the tokens of its people (its owner, not a member): they stop at once, the other
        company goes on, and they come back when it is on again;
      - the super admin adds an external MCP server without tools, syncs it, chooses its tools among the ones it
        offers, and the agents get only those.

    It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant, with the module mcp
config.TENANCY.MODE = 'multi';
useDirectAdd();
config.MODULES.mcp = true;
config.MCP.SERVER.RATE_LIMIT.ENABLED = false;
// A tool the people of a company do not have (the audit trail of the platform)
moduleRegistry.register(defineModule({
    name: 'mcp_connect_e2e', version: '1.0.0', description: 'A module of the e2e of Connect your AI', enabledByDefault: true,
    mcpTools: [{ name: 'audit_search', operation: 'GET /audit', permission: 'audit.get_all', readOnly: true, description: 'Search the audit trail' }],
}));
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e phase 4: Connect your AI (a token works only in its company, as its person) and AI tools', () => {
    let app: Express;
    const api = () => request(app);
    const fakeMcp = new FakeMcpServer({ tools: [{ name: 'search', description: 'Searches the docs' }, { name: 'write', description: 'Writes a page' }] });
    const jwts: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const mcpTokens: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${jwts[who]}`, 'x-api-key': apiKey });
    let sequence = 0;
    const rpc = (token: string, method: string, params?: Record<string, unknown>) =>
        api().post('/mcp').set({ authorization: `Bearer ${token}` }).send({ jsonrpc: '2.0', id: ++sequence, method, ...(params ? { params } : {}) });
    const call = (token: string, name: string, args: Record<string, unknown>) => rpc(token, 'tools/call', { name, arguments: args });
    const auditOf = async (action: string) => (await Database.getInstance()).getRepository(AuditLog)
        .find({ where: { action, created_date: MoreThanOrEqual(startedAt) }, order: { id: 'ASC' } });

    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        jwts[who] = res.body.data.access_token;
    }

    async function newToken(who: string, body: Record<string, unknown>): Promise<{ id: number; token: string; data: any }> {
        const res = await api().post('/mcp/tokens').set(as(who)).send(body);
        expect(res.status).toBe(200);
        return { id: res.body.data.id, token: res.body.data.token, data: res.body.data };
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.MODULES.ai = true;
        resetAI();
        resetMcpCatalog();
        AIProviderFactory.useProvider(new FakeAI());
        app = await createApp();
        await fakeMcp.start();
        const ds = await Database.getInstance();
        const login = async (email: string, password: string) =>
            (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
        for (const who of ['ownerA', 'ownerB', 'member']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            jwts[who] = await login(emailOf(who), PASSWORD);
        }
        jwts.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        for (const [who, org] of [['ownerA', 'A'], ['ownerB', 'B']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Org ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
            await switchTo(who, orgs[org]);
            expect((await api().post('/organization_member/add').set(as(who)).send({ user_id: ids.member })).status).toBe(200);
        }
        // The same person makes one token in each company; the owner of B makes one in B
        await switchTo('member', orgs.A);
        mcpTokens.A = (await newToken('member', { name: `Claude in A ${run}` })).token;
        await switchTo('member', orgs.B);
        mcpTokens.B = (await newToken('member', { name: `Claude in B ${run}` })).token;
        mcpTokens.ownerB = (await newToken('ownerB', { name: `Owner of B ${run}` })).token;
    });

    afterAll(async () => {
        await fakeMcp.stop();
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const orgIds = Object.values(orgs);
        await ds.getRepository(McpToken).delete({ user_id: In(userIds) });
        await ds.getRepository(McpToken).delete({ name: Like(`%${run}%`) });
        await ds.getRepository(McpServer).delete({ name: Like(`${run}%`) });
        const conversations = await ds.getRepository(AiConversation).find({ where: { user_id: In(userIds) } });
        if (conversations.length > 0) await ds.getRepository(AiMessage).delete({ conversation_id: In(conversations.map(c => c.id)) });
        await ds.getRepository(AiConversation).delete({ user_id: In(userIds) });
        await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
        if (orgIds.length > 0) {
            await ds.getRepository(McpOrganizationSetting).delete({ organization_id: In(orgIds) });
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
        }
        // Only the rows of this file: other suites use the same database at the same time
        const adminId = String(JSON.parse(Buffer.from(String(jwts.admin).split('.')[1] ?? '', 'base64url').toString('utf8') || '{}').id ?? '');
        const actors = [...userIds, adminId].filter(id => id !== '');
        await ds.query('DELETE FROM audit_logs WHERE created_date >= ? AND (actor_id IN (?) OR entity_id IN (?) OR changes LIKE ?)',
            [startedAt, actors, orgIds.length > 0 ? orgIds : [''], `%${run}%`]);
        await ds.query('DELETE FROM audit_logs WHERE created_date >= ? AND action = ? AND actor_id IS NULL AND entity_id IN (?)',
            [startedAt, 'mcp.auth_failed', Object.values(mcpTokens).map(token => token.slice(0, 12))]);
        await ds.query('DELETE FROM user_sessions WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM tenshi_modules WHERE name = ?', ['mcp_connect_e2e']);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        config.MCP.SERVER.RATE_LIMIT.ENABLED = true;
        resetAI();
        resetRateLimitForTests();
        resetMcpCatalog();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('REQUIRED: a token of company A never reads nor changes anything of company B, and never does more than its person may', async () => {
        // The owner of B writes something in B
        const chat = await call(mcpTokens.ownerB, 'ai_chat', { message: `A secret plan of B ${run}` });
        expect(chat.body.result.isError).toBeUndefined();
        const conversationB = JSON.parse(chat.body.result.content[0].text).conversation_id;
        const ds = await Database.getInstance();
        expect((await ds.getRepository(AiConversation).findOneByOrFail({ id: conversationB })).tenant_id).toBe(orgs.B);
        const messagesOfB = await ds.getRepository(AiMessage).count({ where: { conversation_id: conversationB } });

        // Reading it with the token of A: not found, and nothing of it in the answer
        const read = await call(mcpTokens.A, 'ai_get_conversation', { id: conversationB });
        expect(read.body.result.isError).toBe(true);
        expect(read.body.result.content[0].text).toMatch(/^The route answered 404/);
        expect(JSON.stringify(read.body)).not.toContain('secret plan');

        // Writing into it with the token of A: refused, and the conversation of B is as it was
        const write = await call(mcpTokens.A, 'ai_chat', { message: `Written from A ${run}`, conversation_id: conversationB });
        expect(write.body.result.isError).toBe(true);
        expect(JSON.stringify(write.body)).not.toContain('secret plan');
        expect(await ds.getRepository(AiMessage).count({ where: { conversation_id: conversationB } })).toBe(messagesOfB);
        const written = await ds.getRepository(AiMessage).find({ where: { conversation_id: conversationB } });
        expect(written.some(message => String(message.content).includes('Written from A'))).toBe(false);

        // What it writes stays in A
        const own = await call(mcpTokens.A, 'ai_chat', { message: `A note of A ${run}` });
        const conversationA = JSON.parse(own.body.result.content[0].text).conversation_id;
        expect((await ds.getRepository(AiConversation).findOneByOrFail({ id: conversationA })).tenant_id).toBe(orgs.A);

        // Never more than its person may: the tool of the audit trail is not offered and is refused
        const listed = await rpc(mcpTokens.A, 'tools/list');
        expect(listed.body.result.tools.map((tool: any) => tool.name)).not.toContain('audit_search');
        const refused = await call(mcpTokens.A, 'audit_search', {});
        expect(refused.body.error.message).toContain('You do not have the permission audit.get_all');
        expect((await auditOf('mcp.tool_denied')).some(item => JSON.parse(item.changes!).reason === 'permission')).toBe(true);

        // The lists of tokens of B never show the tokens of A (nor the ones of another person)
        const ofOwnerB = await api().get('/mcp/tokens').set(as('ownerB'));
        expect(ofOwnerB.body.data.map((token: any) => token.name)).toEqual([`Owner of B ${run}`]);
        const ofMemberInB = await api().get('/mcp/tokens').set(as('member'));
        expect(ofMemberInB.body.data.map((token: any) => token.name)).toEqual([`Claude in B ${run}`]);
    });

    it('a token ends on the date the person chose; the list, the revocation and the limits are of the company of the session', async () => {
        await switchTo('member', orgs.A);
        const end = new Date(Date.now() + 10 * 86_400_000);
        end.setUTCHours(23, 59, 59, 0);
        const dated = await newToken('member', { name: `Cursor in A ${run}`, expires_at: end.toISOString() });
        expect(new Date(dated.data.expires_at).toISOString()).toBe(end.toISOString());
        expect(dated.data.organization_id).toBe(orgs.A);
        expect((await api().post('/mcp/tokens').set(as('member')).send({ name: 'x', expires_at: '2020-01-01T00:00:00Z' })).status).toBe(400);
        expect((await api().post('/mcp/tokens').set(as('member')).send({ name: 'x', expires_at: new Date(Date.now() + 9999 * 86_400_000).toISOString() })).status).toBe(400);

        const connect = await api().get('/mcp/connect').set(as('member'));
        expect(connect.status).toBe(200);
        expect(connect.body.data).toEqual({
            server_url: config.MCP.SERVER.PUBLIC_URL === '' ? null : config.MCP.SERVER.PUBLIC_URL,
            token_days: config.MCP.SERVER.TOKEN_DAYS, max_tokens: config.MCP.SERVER.MAX_TOKENS_PER_USER,
            tokens_in_use: 3, organization: { tokens_allowed: true },
        });
        expect((await api().get('/mcp/tokens').set(as('member'))).body.data.map((token: any) => token.name)).toEqual([`Cursor in A ${run}`, `Claude in A ${run}`]);

        // In B the token of A cannot be revoked (it is not there); in A it can
        await switchTo('member', orgs.B);
        expect((await api().delete(`/mcp/tokens/${dated.id}`).set(as('member'))).status).toBe(404);
        await switchTo('member', orgs.A);
        const revoked = await api().delete(`/mcp/tokens/${dated.id}`).set(as('member'));
        expect([revoked.status, revoked.body.data.status]).toEqual([200, 'revoked']);
        expect((await api().get('/mcp/connect').set(as('member'))).body.data.tokens_in_use).toBe(2);
    });

    it('shows where a token was last used: the name of the client that connected', async () => {
        const hello = await rpc(mcpTokens.B, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-ai', version: '0.1' } });
        expect(hello.status).toBe(200);
        await switchTo('member', orgs.B);
        const listed = await api().get('/mcp/tokens').set(as('member'));
        expect(listed.body.data[0]).toEqual(expect.objectContaining({ name: `Claude in B ${run}`, last_client: 'claude-ai', last_used_at: expect.any(String) }));
    });

    it('a company turns off the tokens of its people: they stop at once, the other company goes on, and they come back', async () => {
        await switchTo('member', orgs.A);
        // A member does not decide it
        expect((await api().put('/mcp/organization').set(as('member')).send({ tokens_allowed: false })).status).toBe(403);
        expect((await api().get('/mcp/organization').set(as('member'))).status).toBe(403);
        expect((await api().get('/mcp/organization').set(as('ownerA'))).body.data).toEqual({ tokens_allowed: true });
        expect((await api().put('/mcp/organization').set(as('ownerA')).send({ tokens_allowed: 'no' })).status).toBe(400);
        const off = await api().put('/mcp/organization').set(as('ownerA')).send({ tokens_allowed: false });
        expect([off.status, off.body.data]).toEqual([200, { tokens_allowed: false }]);

        const stopped = await rpc(mcpTokens.A, 'ping');
        expect(stopped.status).toBe(403);
        expect(stopped.body.error.message).toContain('Your company does not let its people connect their own AI');
        expect((await rpc(mcpTokens.B, 'ping')).status).toBe(200);
        expect((await api().post('/mcp/tokens').set(as('member')).send({ name: 'Not now' })).status).toBe(403);
        expect((await api().get('/mcp/connect').set(as('member'))).body.data.organization).toEqual({ tokens_allowed: false });
        // B decides for B only
        expect((await api().get('/mcp/organization').set(as('ownerB'))).body.data).toEqual({ tokens_allowed: true });

        expect((await api().put('/mcp/organization').set(as('ownerA')).send({ tokens_allowed: true })).status).toBe(200);
        expect((await rpc(mcpTokens.A, 'ping')).status).toBe(200);
        expect((await auditOf('mcp.organization_changed')).map(item => [item.entity_id, JSON.parse(item.changes!).connect_allowed]))
            .toEqual([[orgs.A, false], [orgs.A, true]]);
    });

    it('AI tools: the super admin adds a server without tools, syncs it, chooses among the tools it offers; the others never reach the agents', async () => {
        const created = await api().post('/mcp/servers').set(as('admin')).send({ name: `${run}d`, url: fakeMcp.url(), description: 'The docs' });
        expect(created.status).toBe(200);
        expect(created.body.data).toEqual(expect.objectContaining({ tools: [], offered: [] }));
        const id = created.body.data.id;
        // A person of a company never manages them
        expect((await api().get('/mcp/servers').set(as('ownerA'))).status).toBe(403);

        const first = await api().post(`/mcp/servers/${id}/sync`).set(as('admin'));
        expect(first.status).toBe(200);
        expect(first.body.data.server.offered).toEqual([
            { name: 'search', description: 'Searches the docs', refused: null, allowed: false },
            { name: 'write', description: 'Writes a page', refused: null, allowed: false },
        ]);
        const chosen = await api().put(`/mcp/servers/${id}`).set(as('admin')).send({ tools: [{ name: 'write', approval: true }] });
        expect(chosen.body.data.offered.map((tool: any) => [tool.name, tool.allowed])).toEqual([['search', false], ['write', true]]);
        const second = await api().post(`/mcp/servers/${id}/sync`).set(as('admin'));
        expect(second.body.data.server.tools).toEqual([{ name: 'write', approval: true, synced: true, description: 'Writes a page' }]);

        const { externalMcpTools } = require('@TenshiJS/mcp/client/McpServerDirectory');
        expect((await externalMcpTools([`${run}d`])).map((tool: any) => [tool.definition.name, tool.sideEffects])).toEqual([[`${run}d__write`, true]]);
        expect((await api().delete(`/mcp/servers/${id}`).set(as('admin'))).status).toBe(200);
    });
});
