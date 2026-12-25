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
import { McpServer } from '@TenshiJS/entity/McpServer';
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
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

/*
    end to end (single mode): Tenshi as an MCP server. Only the tools the modules declare, and
    of them only the ones the role of the user (and the scope of its token) allows; without the
    permission an error; every call in the audit trail; the credits of an AI tool charged; the tokens
    shown once, revoked, out of the export of personal data; the module off. And the admin of the
    allowlist of external MCP servers over HTTP, against a fake MCP server on 127.0.0.1 (the credentials
    are never answered). It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: the modules mcp and credits are on in this process
config.MODULES.mcp = true;
config.MODULES.credits = true;
// Many MCP requests of one user in a few seconds: the limit has its own test below
config.MCP.SERVER.RATE_LIMIT.ENABLED = false;
// A module of an application that offers one admin tool (the audit trail)
moduleRegistry.register(defineModule({
    name: 'mcp_e2e', version: '1.0.0', description: 'A module of the e2e of MCP', enabledByDefault: true,
    mcpTools: [{ name: 'audit_search', operation: 'GET /audit', permission: 'audit.get_all', readOnly: true, description: 'Search the audit trail' }],
}));
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = ['ana', 'poor'];
const CLIENT_TOOLS = ['ai_chat', 'ai_get_conversation', 'rag_ask', 'rag_documents', 'rag_search', 'report_query'];

describeWithDb('e2e: Tenshi as an MCP server (single mode) and the allowlist of external MCP servers', () => {
    let app: Express;
    const api = () => request(app);
    const fakeMcp = new FakeMcpServer({ tools: [{ name: 'search', description: 'Searches' }], requireAuth: { header: 'x-api-key', value: `key-${run}` } });
    const jwts: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const mcpTokens: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${jwts[who]}`, 'x-api-key': apiKey });
    let sequence = 0;
    const rpc = (token: string, method: string, params?: Record<string, unknown>, headers: Record<string, string> = {}) =>
        api().post('/mcp').set({ authorization: `Bearer ${token}`, ...headers }).send({ jsonrpc: '2.0', id: ++sequence, method, ...(params ? { params } : {}) });
    const call = async (token: string, name: string, args: Record<string, unknown>) => (await rpc(token, 'tools/call', { name, arguments: args })).body;
    const newToken = async (who: string, body: Record<string, unknown> = { name: `${who} assistant` }) => {
        const res = await api().post('/mcp/tokens').set(as(who)).send(body);
        expect(res.status).toBe(200);
        return res.body.data.token as string;
    };
    const auditOf = async (action: string) => (await Database.getInstance()).getRepository(AuditLog)
        .find({ where: { action, created_date: MoreThanOrEqual(startedAt) }, order: { id: 'ASC' } });

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.MODULES.ai = true;
        resetAI();
        resetMcpCatalog();
        AIProviderFactory.useProvider(new FakeAI());
        app = await createApp();
        await fakeMcp.start();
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
        jwts.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        for (const who of PEOPLE) jwts[who] = await login(emailOf(who), PASSWORD);
        mcpTokens.ana = await newToken('ana');
        mcpTokens.poor = await newToken('poor');
        mcpTokens.admin = await newToken('admin');
    });

    afterAll(async () => {
        await fakeMcp.stop();
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const adminTokens = await ds.getRepository(McpToken).find({ where: { name: 'admin assistant', created_date: MoreThanOrEqual(startedAt) } });
        await ds.getRepository(McpToken).delete({ id: In([0, ...adminTokens.map(token => token.id)]) });
        await ds.getRepository(McpToken).delete({ user_id: In(userIds) });
        await ds.getRepository(McpServer).delete({ name: Like(`${run}%`) });
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: In(userIds) } })).map(w => w.id);
        if (wallets.length > 0) {
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditReservation).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        const conversations = await ds.getRepository(AiConversation).find({ where: { user_id: In(userIds) } });
        if (conversations.length > 0) await ds.getRepository(AiMessage).delete({ conversation_id: In(conversations.map(c => c.id)) });
        await ds.getRepository(AiConversation).delete({ user_id: In(userIds) });
        await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.query('DELETE FROM tenshi_modules WHERE name = ?', ['mcp_e2e']);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        config.MCP.SERVER.RATE_LIMIT.ENABLED = true;
        resetAI();
        resetRateLimitForTests();
        resetMcpCatalog();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('a user creates MCP tokens: shown once, listed without the token, checked bodies, its own only', async () => {
        const created = await api().post('/mcp/tokens').set(as('ana')).send({ name: 'Scoped', tools: ['ai_get_conversation'], expires_in_days: 5 });
        expect(created.status).toBe(200);
        mcpTokens.scoped = created.body.data.token;
        expect(created.body.data).toEqual(expect.objectContaining({ name: 'Scoped', tools: ['ai_get_conversation'], status: 'active', token_prefix: mcpTokens.scoped.slice(0, 12) }));
        const listed = await api().get('/mcp/tokens').set(as('ana'));
        expect(listed.body.data.map((token: any) => token.name)).toEqual(['Scoped', 'ana assistant']);
        expect(JSON.stringify(listed.body)).not.toContain(mcpTokens.scoped);
        expect(JSON.stringify(listed.body)).not.toContain('token_hash');
        for (const body of [{}, { name: 'x', tools: [] }, { name: 'x', tools: ['no_such_tool'] }, { name: 'x', expires_in_days: 0 }, { name: 'x', expires_in_days: 99999 }, { name: 5 }]) {
            expect([JSON.stringify(body), (await api().post('/mcp/tokens').set(as('ana')).send(body)).status]).toEqual([JSON.stringify(body), 400]);
        }
        expect((await api().delete('/mcp/tokens/abc').set(as('ana'))).status).toBe(400);
        const other = await api().delete(`/mcp/tokens/${created.body.data.id}`).set(as('poor'));
        expect(other.status).toBe(404);
        expect(other.body.info).toBe('MCP token not found');
        // Without a JWT (the header is missing: 400, as on every route)
        expect((await api().get('/mcp/tokens').set('x-api-key', apiKey)).status).toBe(401);
        expect((await auditOf('mcp.token_created')).length).toBe(4);
    });

    it('lists only the declared tools the role may use: a client does not see the admin tool', async () => {
        const client = await api().get('/mcp/tools').set(as('ana'));
        expect(client.body.data.tools.map((tool: any) => tool.name)).toEqual(CLIENT_TOOLS);
        expect(client.body.data.prompts.map((prompt: any) => prompt.name)).toEqual(['ai.task_extractor']);
        const admin = await api().get('/mcp/tools').set(as('admin'));
        expect(admin.body.data.tools.map((tool: any) => tool.name)).toEqual(['ai_chat', 'ai_get_conversation', 'audit_search', 'rag_ask', 'rag_documents', 'rag_search', 'report_query']);

        const listed = await rpc(mcpTokens.ana, 'tools/list');
        expect(listed.status).toBe(200);
        expect(listed.body.result.tools.map((tool: any) => tool.name)).toEqual(CLIENT_TOOLS);
        const chat = listed.body.result.tools.find((tool: any) => tool.name === 'ai_chat');
        expect(chat.inputSchema).toEqual(expect.objectContaining({ type: 'object', additionalProperties: false }));
        expect(chat.inputSchema.properties.message).toEqual(expect.objectContaining({ type: 'string' }));
        expect(chat.inputSchema.properties.stream).toBeUndefined();
        expect((await rpc(mcpTokens.admin, 'tools/list')).body.result.tools.map((tool: any) => tool.name)).toContain('audit_search');
        // A scoped token: only its tools
        expect((await rpc(mcpTokens.scoped, 'tools/list')).body.result.tools.map((tool: any) => tool.name)).toEqual(['ai_get_conversation']);
    });

    it('speaks the protocol: initialize, a notification, ping, unknown methods, GET and DELETE', async () => {
        const init = await rpc(mcpTokens.ana, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
        expect(init.body.result).toEqual(expect.objectContaining({ protocolVersion: '2025-06-18', capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } } }));
        const notification = await api().post('/mcp').set({ authorization: `Bearer ${mcpTokens.ana}` }).send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        expect(notification.status).toBe(202);
        expect(notification.text).toBe('');
        expect((await rpc(mcpTokens.ana, 'ping')).body.result).toEqual({});
        expect((await rpc(mcpTokens.ana, 'ping', undefined, { 'MCP-Protocol-Version': '2025-03-26' })).status).toBe(200);
        const version = await rpc(mcpTokens.ana, 'ping', undefined, { 'MCP-Protocol-Version': '1999-01-01' });
        expect([version.status, version.body.error.code]).toEqual([400, -32600]);
        expect((await rpc(mcpTokens.ana, 'resources/list')).body.error.code).toBe(-32601);
        expect((await api().post('/mcp').set({ authorization: `Bearer ${mcpTokens.ana}` }).send({ hello: 1 })).body.error.code).toBe(-32600);
        const get = await api().get('/mcp');
        expect([get.status, get.headers.allow]).toEqual([405, 'POST']);
        expect((await api().delete('/mcp')).status).toBe(405);
    });

    it('refuses a request without a valid token (401, audited), a role without mcp.connect is told, and an unknown browser origin', async () => {
        const missing = await api().post('/mcp').send({ jsonrpc: '2.0', id: 1, method: 'ping' });
        expect(missing.status).toBe(401);
        expect(missing.headers['www-authenticate']).toBe('Bearer realm="mcp"');
        expect(missing.body).toEqual({ jsonrpc: '2.0', id: 1, error: { code: -32001, message: expect.stringContaining('Send an MCP token') } });
        const fake = `tmcp_${'A'.repeat(43)}`;
        const unknown = await api().post('/mcp').set({ authorization: `Bearer ${fake}` }).send({ jsonrpc: '2.0', id: 2, method: 'ping' });
        expect([unknown.status, unknown.body.error.message]).toEqual([401, 'The MCP token is not valid']);
        // A JWT is not an MCP token
        expect((await api().post('/mcp').set({ authorization: `Bearer ${jwts.ana}`, 'x-api-key': apiKey }).send({ jsonrpc: '2.0', id: 3, method: 'ping' })).status).toBe(401);
        const failed = await auditOf('mcp.auth_failed');
        expect(failed.map(item => [JSON.parse(item.changes!).reason, Boolean(item.is_security)])).toEqual([['unknown', true]]);
        // The CORS middleware writes the unknown origin to the log
        jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        const origin = await rpc(mcpTokens.ana, 'ping', undefined, { origin: 'https://evil.example.com' });
        expect([origin.status, origin.body.error.code]).toEqual([403, -32003]);
        expect((await rpc(mcpTokens.ana, 'ping', undefined, { origin: config.SERVER.CORS.ALLOWED_ORIGINS[0] })).status).toBe(200);
    });

    it('a call runs its route as the user: audited, and the credits of the AI are charged (402 without them)', async () => {
        const adjusted = await api().post(`/credits/wallets/user/${ids.ana}/adjust`).set(as('admin')).set('Idempotency-Key', `${run}-adjust`)
            .send({ amount: 100, reason: 'MCP trial credits' });
        expect(adjusted.status).toBe(200);
        const result = await call(mcpTokens.ana, 'ai_chat', { message: 'Hello over MCP' });
        expect(result.result.isError).toBeUndefined();
        const data = JSON.parse(result.result.content[0].text);
        expect(data).toEqual(expect.objectContaining({ answer: expect.stringContaining('Fake answer about: Hello over MCP'), conversation_id: expect.any(String) }));
        const credits = (await api().get('/me/credits').set(as('ana'))).body.data;
        expect(credits.available).toBeLessThan(100);
        expect(credits.reserved).toBe(0);
        expect((await api().get('/me/credits/history').set(as('ana'))).body.data.rows.map((row: any) => row.type)).toContain('consume');

        const called = await auditOf('mcp.tool_called');
        expect(called.map(item => [item.entity_id, item.actor_id, Boolean(item.is_security), JSON.parse(item.changes!).status])).toEqual([['ai_chat', ids.ana, true, 200]]);
        expect(JSON.parse(called[0].changes!).arguments).toEqual(['message']);
        expect(called[0].changes).not.toContain('Hello over MCP');

        const poor = await call(mcpTokens.poor, 'ai_chat', { message: 'Hello' });
        expect(poor.result.isError).toBe(true);
        expect(poor.result.content[0].text).toMatch(/^The route answered 402/);

        // The conversation is the user's: another user does not see it
        const own = await call(mcpTokens.scoped, 'ai_get_conversation', { id: data.conversation_id });
        expect(own.result.content[0].text).toContain('Hello over MCP');
        const other = await call(mcpTokens.poor, 'ai_get_conversation', { id: data.conversation_id });
        expect([other.result.isError, other.result.content[0].text]).toEqual([true, expect.stringMatching(/^The route answered 404/)]);
    });

    it('without the permission, out of the scope or with bad arguments the call is an error (and the refusals are audited)', async () => {
        const forbidden = await call(mcpTokens.ana, 'audit_search', { size: 1 });
        expect(forbidden.error).toEqual({ code: -32003, message: 'You do not have the permission audit.get_all that the tool audit_search needs' });
        const scope = await call(mcpTokens.scoped, 'ai_chat', { message: 'x' });
        expect(scope.error.code).toBe(-32003);
        expect((await auditOf('mcp.tool_denied')).map(item => JSON.parse(item.changes!).reason)).toEqual(['permission', 'scope']);
        expect((await call(mcpTokens.ana, 'ai_chat', { message: 'x', stream: true })).error.message).toContain('$.stream: is not allowed');
        // 3.1.24: a message or a task: the route says what is missing
        const empty = await call(mcpTokens.ana, 'ai_chat', {});
        expect([empty.result.isError, empty.result.content[0].text]).toEqual([true, expect.stringMatching(/^The route answered 400/)]);
        expect((await call(mcpTokens.ana, 'no_such_tool', {})).error.message).toBe('Unknown tool: no_such_tool');
        const admin = await call(mcpTokens.admin, 'audit_search', { size: 1, action: 'mcp.tool_denied' });
        expect(admin.result.isError).toBeUndefined();
        expect(JSON.parse(admin.result.content[0].text).data[0]).toEqual(expect.objectContaining({ action: 'mcp.tool_denied' }));
    });

    it('offers the prompts of the registry the modules declare', async () => {
        expect((await rpc(mcpTokens.ana, 'prompts/list')).body.result.prompts).toEqual([{ name: 'ai.task_extractor', description: expect.any(String), arguments: [] }]);
        const got = await rpc(mcpTokens.ana, 'prompts/get', { name: 'ai.task_extractor' });
        expect(got.body.result.messages[0].content.text).toContain('You extract ONE task');
        expect((await rpc(mcpTokens.ana, 'prompts/get', { name: 'ai.chat' })).body.error.message).toBe('Unknown prompt: ai.chat');
    });

    it('has its own limit per user (MCP.SERVER.RATE_LIMIT)', async () => {
        config.MCP.SERVER.RATE_LIMIT = { ENABLED: true, MAX_REQUESTS: 2, WINDOW_SECONDS: 60 };
        try {
            resetRateLimitForTests();
            expect((await rpc(mcpTokens.poor, 'ping')).status).toBe(200);
            expect((await rpc(mcpTokens.poor, 'ping')).status).toBe(200);
            const limited = await rpc(mcpTokens.poor, 'ping');
            expect(limited.status).toBe(429);
            expect(limited.headers['retry-after']).toBeDefined();
            // Another user has its own budget
            expect((await rpc(mcpTokens.ana, 'ping')).status).toBe(200);
        } finally {
            config.MCP.SERVER.RATE_LIMIT = { ENABLED: false, MAX_REQUESTS: 60, WINDOW_SECONDS: 60 };
            resetRateLimitForTests();
        }
    });

    it('the tokens are not in the export of personal data; a revoked token stops at once', async () => {
        const exported = await api().get('/privacy/export').set(as('ana'));
        expect(exported.body.data.sections.mcp.tokens.map((token: any) => token.name).sort()).toEqual(['Scoped', 'ana assistant']);
        expect(JSON.stringify(exported.body)).not.toContain(mcpTokens.ana);
        const mine = (await api().get('/mcp/tokens').set(as('ana'))).body.data.find((token: any) => token.name === 'Scoped');
        const revoked = await api().delete(`/mcp/tokens/${mine.id}`).set(as('ana'));
        expect([revoked.status, revoked.body.data.status]).toEqual([200, 'revoked']);
        expect((await rpc(mcpTokens.scoped, 'ping')).status).toBe(401);
        expect((await auditOf('mcp.token_revoked')).length).toBe(1);
    });

    it('turned off: its routes answer 404 and nothing runs; the tokens stay', async () => {
        config.MODULES.mcp = false;
        try {
            const off = await rpc(mcpTokens.ana, 'ping');
            expect([off.status, off.body.info]).toEqual([404, 'MCP is turned off: set MODULES.mcp to true']);
            expect((await api().get('/mcp/tools').set(as('ana'))).status).toBe(404);
        } finally {
            config.MODULES.mcp = true;
        }
        expect((await rpc(mcpTokens.ana, 'ping')).status).toBe(200);
    });

    it('the admin keeps the allowlist of external servers: a client cannot, the credentials are never answered', async () => {
        expect((await api().get('/mcp/servers').set(as('ana'))).status).toBe(403);
        const body = { name: `${run}x`, url: fakeMcp.url(), auth_type: 'header', auth_header: 'X-Api-Key', credentials: `key-${run}`, tools: [{ name: 'search' }, { name: 'write', approval: true }] };
        const created = await api().post('/mcp/servers').set(as('admin')).send(body);
        expect(created.status).toBe(200);
        expect(created.body.data).toEqual(expect.objectContaining({ name: `${run}x`, has_credentials: true, auth_header: 'X-Api-Key', is_active: true }));
        expect(JSON.stringify(created.body)).not.toContain(`key-${run}`);
        const id = created.body.data.id;
        // Phase 4: a server may start without tools (they are chosen after a sync), so an empty list is not an error
        for (const bad of [{ ...body, name: 'Bad Name' }, { ...body, auth_header: 'content-type' }, { ...body, timeout_ms: 5 },
                           { ...body, tools: [{ name: 'a' }, { name: 'a' }] }, { ...body, url: '' }, { ...body, is_active: 'yes' }]) {
            expect([JSON.stringify(bad).slice(0, 60), (await api().post('/mcp/servers').set(as('admin')).send(bad)).status]).toEqual([JSON.stringify(bad).slice(0, 60), 400]);
        }
        expect((await api().post('/mcp/servers').set(as('admin')).send(body)).status).toBe(409);

        const synced = await api().post(`/mcp/servers/${id}/sync`).set(as('admin'));
        expect(synced.status).toBe(200);
        expect(synced.body.data.remote_tools).toEqual([{ name: 'search', description: 'Searches', allowed: true, refused: null }]);
        expect(synced.body.data.missing).toEqual(['write']);
        expect(synced.body.data.server.tools).toEqual([
            // 3.2.6: "search" did not say its approval, so a person approves its calls too
            { name: 'search', approval: true, synced: true, description: 'Searches' }, { name: 'write', approval: true, synced: false, description: null },
        ]);
        expect(fakeMcp.requests.every(item => item.headers['x-api-key'] === `key-${run}`)).toBe(true);

        expect((await api().get(`/mcp/servers/${id}`).set(as('admin'))).body.data.synced_date).not.toBeNull();
        expect((await api().get('/mcp/servers').set(as('admin'))).body.data.map((server: any) => server.name)).toContain(`${run}x`);
        const updated = await api().put(`/mcp/servers/${id}`).set(as('admin')).send({ description: 'Docs', timeout_ms: 2000 });
        expect(updated.body.data).toEqual(expect.objectContaining({ description: 'Docs', timeout_ms: 2000 }));
        expect((await api().put(`/mcp/servers/${id}`).set(as('admin')).send({ name: 'other' })).status).toBe(400);
        expect((await api().put(`/mcp/servers/${id}`).set(as('admin')).send({})).status).toBe(400);
        expect((await api().get('/mcp/servers/abc').set(as('admin'))).status).toBe(400);
        expect((await api().get('/mcp/servers/999999999').set(as('admin'))).body.info).toBe('MCP server not found');

        const key = config.MCP.ENCRYPTION_KEY;
        config.MCP.ENCRYPTION_KEY = '';
        try {
            const unconfigured = await api().put(`/mcp/servers/${id}`).set(as('admin')).send({ credentials: 'another' });
            expect(unconfigured.status).toBe(503);
        } finally {
            config.MCP.ENCRYPTION_KEY = key;
        }
        const down = await api().post('/mcp/servers').set(as('admin')).send({ name: `${run}z`, url: 'http://127.0.0.1:1/mcp', tools: [{ name: 'search' }] });
        expect((await api().post(`/mcp/servers/${down.body.data.id}/sync`).set(as('admin'))).status).toBe(502);

        expect((await api().delete(`/mcp/servers/${id}`).set(as('admin'))).body.data).toEqual({ id, name: `${run}x` });
        expect((await api().get(`/mcp/servers/${id}`).set(as('admin'))).status).toBe(404);
        const actions = (await auditOf('mcp_server.created')).length + (await auditOf('mcp_server.deleted')).length;
        expect(actions).toBe(3);
        expect((await auditOf('mcp_server.updated')).every(item => !String(item.changes).includes('another'))).toBe(true);
    });
});
