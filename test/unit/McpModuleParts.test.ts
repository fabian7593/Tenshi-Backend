/**
 * The pieces of the module mcp without a database: the readers of the bodies, the answers
 * (never a token, never the credentials) and the status of each error.
 */
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { McpError } from '@TenshiJS/mcp/McpErrors';
import { readServerBody, readTokenBody } from '@TenshiJS/builtin/mcp/validations/McpValidations';
import { serverToResponse, syncToResponse, tokenToResponse } from '@TenshiJS/builtin/mcp/dtos/McpDTO';
import { answerRuleErrorOrGeneral } from '@TenshiJS/errors/answerRuleError';
import { MCP_RULES } from '@TenshiJS/builtin/mcp/utils/McpErrorRules';
import { mcpModule } from '@TenshiJS/builtin/mcp/McpModule';
import { fakeRequest, fakeResponse, withLocals } from '../support/http';

const config = ConfigManager.getInstance().getConfig();
const req = (body: unknown) => fakeRequest({ body } as any);
const failure = (work: () => unknown): string => {
    try { work(); } catch (error) { expect(error).toBeInstanceOf(McpError); return (error as Error).message; }
    throw new Error('it did not fail');
};

describe('the body of POST /mcp/tokens', () => {
    it('needs a name; the tools are a list of names or nothing; the days are 1 to MCP.SERVER.TOKEN_DAYS', () => {
        expect(readTokenBody(req({ name: ' My assistant ' }))).toEqual({ name: 'My assistant', tools: null, expiresInDays: config.MCP.SERVER.TOKEN_DAYS });
        expect(readTokenBody(req({ name: 'x', tools: ['a', 'a', 'b'], expires_in_days: 7 }))).toEqual({ name: 'x', tools: ['a', 'b'], expiresInDays: 7 });
        expect(readTokenBody(req({ name: 'x', tools: null, expires_in_days: null })).tools).toBeNull();
        expect(failure(() => readTokenBody(req(null)))).toContain('name is required');
        expect(failure(() => readTokenBody(req({ name: '   ' })))).toContain('name is required');
        expect(failure(() => readTokenBody(req({ name: 'x', tools: 'a' })))).toContain('tools must be a list');
        expect(failure(() => readTokenBody(req({ name: 'x', tools: [1] })))).toContain('tools must be a list');
        expect(failure(() => readTokenBody(req({ name: 'x', expires_in_days: true })))).toContain('expires_in_days must be a whole number');
        expect(failure(() => readTokenBody(req({ name: 'x', expires_in_days: 1.5 })))).toContain('expires_in_days must be a whole number');
    });
});

describe('the body of POST and PUT /mcp/servers', () => {
    const full = { name: 'docs', url: ' https://mcp.example.com/mcp ', tools: ['search', { name: 'write', approval: true }] };

    it('reads a new server', () => {
        expect(readServerBody(req({ ...full, description: ' Docs ', auth_type: 'header', auth_header: 'X-Api-Key', credentials: 's', timeout_ms: 500, is_active: false }), false)).toEqual({
            name: 'docs', url: 'https://mcp.example.com/mcp', description: 'Docs', authType: 'header', authHeader: 'X-Api-Key', credentials: 's',
            tools: [{ name: 'search', approval: true }, { name: 'write', approval: true }], timeoutMs: 500, isActive: false,
        });
        expect(readServerBody(req({ ...full, description: '', auth_header: null, credentials: null }), false))
            .toEqual(expect.objectContaining({ description: null, authHeader: null, credentials: null }));
        // 3.2.6: only an explicit false lets a tool run without a person
        expect(readServerBody(req({ ...full, tools: [{ name: 'search', approval: false }] }), false)).toEqual(expect.objectContaining({ tools: [{ name: 'search', approval: false }] }));
    });

    it('says what is wrong', () => {
        const problems: Array<[unknown, boolean, string]> = [
            [{ ...full, name: 'Docs' }, false, 'name is required'],
            [{ ...full, url: 5 }, false, 'url is required'],
            [{ name: 'docs' }, true, 'name never changes'],
            [{ url: ' ' }, true, 'url must be the Streamable HTTP endpoint'],
            [{ description: 5 }, true, 'description must be a text'],
            [{ auth_type: 'basic' }, true, 'auth_type must be one of none, bearer, header'],
            [{ auth_header: 'Bad Header!' }, true, 'auth_header must be the name of a header'],
            [{ auth_header: 'Mcp-Session-Id' }, true, 'auth_header must be the name of a header'],
            [{ credentials: '' }, true, 'credentials must be the secret'],
            [{ credentials: 5 }, true, 'credentials must be the secret'],
            [{ credentials: 'x'.repeat(4001) }, true, 'credentials must be the secret'],
            [{ tools: 'search' }, true, 'tools must be a list of at most 100'],
            [{ tools: Array.from({ length: 101 }, (_, index) => `t${index}`) }, true, 'tools must be a list of at most 100'],
            [{ tools: [{ name: 'bad name' }] }, true, 'every tool needs a name'],
            [{ tools: [{}] }, true, 'every tool needs a name'],
            [{ tools: ['a', 'a'] }, true, 'the tool "a" is repeated'],
            [{ tools: [{ name: 'a', approval: 'yes' }] }, true, 'approval of the tool "a" must be true or false'],
            [{ timeout_ms: 99999999 }, true, 'timeout_ms must be a whole number'],
            [{ is_active: 1 }, true, 'is_active must be true or false'],
            [{}, true, 'Send at least one of'],
        ];
        for (const [body, partial, message] of problems) {
            expect([JSON.stringify(body).slice(0, 40), failure(() => readServerBody(req(body), partial))]).toEqual([JSON.stringify(body).slice(0, 40), expect.stringContaining(message)]);
        }
        expect(readServerBody(req({ is_active: true }), true)).toEqual({ isActive: true });
    });
});

describe('the answers of the module', () => {
    it('a token never has its secret nor its hash, and says whether it works', () => {
        const now = new Date('2026-11-29T00:00:00Z');
        const token: any = { id: 1, name: 'n', token_prefix: 'tmcp_abcdefg', token_hash: 'h'.repeat(64), tools: null, organization_id: null,
            expires_at: new Date('2026-12-01T00:00:00Z'), last_used_at: null, revoked_date: null, created_date: now };
        expect(tokenToResponse(token, now)).toEqual(expect.objectContaining({ status: 'active', tools: null, organization_id: null }));
        expect(JSON.stringify(tokenToResponse(token, now))).not.toContain('hhhh');
        expect(tokenToResponse({ ...token, expires_at: now }, now).status).toBe('expired');
        expect(tokenToResponse({ ...token, revoked_date: now }, now).status).toBe('revoked');
        expect(tokenToResponse(token).status).toBeDefined();
    });

    it('a server never has its credentials; a sync lists what it found', () => {
        const server: any = { id: 2, name: 'docs', url: 'https://x', description: null, auth_type: 'bearer', auth_header: null, credentials_encrypted: 'v1.secret',
            tools: '[{"name":"search","approval":false}]', tool_definitions: '[{"name":"search","description":"Searches","input_schema":{}}]',
            synced_date: null, timeout_ms: '15000', is_active: 1, created_date: new Date(), updated_date: null };
        const answer = serverToResponse(server);
        expect(answer).toEqual(expect.objectContaining({ has_credentials: true, timeout_ms: 15000, is_active: true,
            tools: [{ name: 'search', approval: false, synced: true, description: 'Searches' }] }));
        expect(JSON.stringify(answer)).not.toContain('v1.secret');
        expect(serverToResponse({ ...server, credentials_encrypted: null, description: undefined }).has_credentials).toBe(false);
        expect(syncToResponse(server, { definitions: [], tools: [], missing: ['x'] })).toEqual(expect.objectContaining({ remote_tools: [], missing: ['x'] }));
    });
});

describe('the endpoint POST /mcp (its steps without a database)', () => {
    const tokens = require('@TenshiJS/mcp/server/McpTokens');
    const audit = require('@TenshiJS/audit/AuditRecorder');
    const { McpEndpoint } = require('@TenshiJS/mcp/server/McpEndpoint');
    const McpProtocolController = require('@TenshiJS/builtin/mcp/controllers/McpProtocolController').default;
    // Without its constructor: a controller opens the database for its repository, and these steps need none
    const controller: any = Object.assign(Object.create(McpProtocolController.prototype), { controllerName: 'MCP_TOKEN_CONTROLLER' });
    const response = () => {
        const res: any = fakeResponse();
        res.end = () => { res.headersSent = true; return res; };
        return res;
    };
    afterEach(() => jest.restoreAllMocks());

    it('a role without mcp.connect is told so (403); the other refusals say only "not valid" (401); both are audited', async () => {
        const recorded = jest.spyOn(audit, 'recordAudit').mockResolvedValue(undefined);
        jest.spyOn(tokens, 'authenticateMcpToken').mockResolvedValueOnce({ ok: false, reason: 'no_permission', tokenPrefix: 'tmcp_abcdefg' })
            .mockResolvedValueOnce({ ok: false, reason: 'expired', tokenPrefix: 'tmcp_abcdefg' });
        const next = jest.fn();
        const first = response();
        await controller.authenticate(fakeRequest({ headers: { authorization: 'Bearer x' }, body: { id: 4 } } as any), first, next);
        expect([first.statusCode, first.body.error.code, first.headers['www-authenticate']]).toEqual([403, -32003, 'Bearer realm="mcp"']);
        expect(first.body.id).toBe(4);
        const second = response();
        await controller.authenticate(fakeRequest({ headers: {}, body: null } as any), second, next);
        expect([second.statusCode, second.body.error.message, second.body.id]).toEqual([401, 'The MCP token is not valid', null]);
        expect(recorded.mock.calls.map(([entry]: any) => entry.changes.reason)).toEqual(['no_permission', 'expired']);
        expect(next).not.toHaveBeenCalled();
    });

    it('an error of Tenshi answers a reference, never its text; GET and DELETE answer 405', async () => {
        jest.spyOn(tokens, 'authenticateMcpToken').mockRejectedValue(new Error('the database is down'));
        const failed = response();
        await controller.authenticate(fakeRequest({ headers: {}, body: { id: 'a' } } as any), failed, jest.fn());
        expect([failed.statusCode, failed.body.id]).toEqual([500, 'a']);
        expect(failed.body.error.message).toMatch(/^The request failed\. Error reference: /);
        expect(JSON.stringify(failed.body)).not.toContain('database is down');

        jest.spyOn(McpEndpoint.prototype, 'handle').mockRejectedValue(new Error('boom'));
        const broken = response();
        broken.locals.mcpCaller = {};
        await controller.message(fakeRequest({ headers: {}, body: {}, app: {} } as any), broken);
        expect(broken.statusCode).toBe(500);
        const sent = response();
        sent.headersSent = true;
        await controller.message(fakeRequest({ headers: {}, body: {}, app: {} } as any), sent);
        expect(sent.body).toBeUndefined();

        const notAllowed = response();
        controller.notAllowed(fakeRequest(), notAllowed);
        expect([notAllowed.statusCode, notAllowed.headers.allow]).toEqual([405, 'POST']);
        await expect(controller.answerError({ getResponse: () => ({ locals: { httpExec: { generalError: async () => 'general' } } }), getMethod: () => 'm' }, new Error('x'))).resolves.toBe('general');
    });
});

describe('the status of each error', () => {
    const answer = (error: unknown) => {
        const request = fakeRequest();
        const res = fakeResponse();
        withLocals(request, res, { id: 'u-1', email: 'a@example.com', role: 'r' });
        return { result: answerRuleErrorOrGeneral(res.locals.httpExec, error, MCP_RULES, { method: 'test', controller: 'Test', userId: 'u-1' }), res };
    };

    it('an McpError with its status and message; anything else a general error', async () => {
        const cases: Array<[string, number]> = [['invalid', 400], ['conflict', 409], ['not_found', 404], ['not_allowed', 403], ['tool_not_allowed', 403], ['remote_error', 502], ['unreachable', 502], ['not_configured', 503], ['organization_off', 403]];
        for (const [code, status] of cases) {
            const { res } = answer(new McpError(code as any, `because ${code}`));
            expect([code, res.statusCode]).toEqual([code, status]);
        }
        expect(answer(new McpError('invalid', 'say why')).res.body.info).toBe('say why');
        const general = answer(new Error('boom'));
        await general.result;
        expect(general.res.statusCode).toBe(500);
        expect(JSON.stringify(general.res.body)).not.toContain('boom');
    });

    it('the module is off by default and declares its permissions and audited actions', () => {
        expect(mcpModule.enabledByDefault).toBe(false);
        expect(mcpModule.permissions!.map(permission => [permission.key, permission.grantTo])).toEqual([
            ['mcp.connect', ['admin', 'client']], ['mcp.use_tools', ['admin']], ['mcp.manage', ['admin']], ['mcp.organization', ['admin', 'owner']],
        ]);
        expect(mcpModule.permissions!.find(permission => permission.key === 'mcp.organization')!.scope).toBe('organization');
        expect(mcpModule.auditedActions).toEqual(expect.arrayContaining(['mcp.tool_called', 'mcp.tool_denied', 'mcp.external_tool_called']));
    });
});
