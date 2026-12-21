/**
 * The MCP server of Tenshi without a database: the protocol, the declarations of the
 * modules, the input of a tool from openapi.json, the request of its route, the tokens and their
 * checks, the answers of the endpoint, the request in process and the stdio bridge.
 */
import fs from 'fs';
import path from 'path';
import express from 'express';
import { PassThrough } from 'stream';
import ConfigManager, { normalizeMcpConfig, MCP_ROUTES_WITHOUT_JWT } from '@TenshiJS/config/ConfigManager';
import { productionConfigWarnings } from '@TenshiJS/config/StartupGuard';
import { defineModule } from '@TenshiJS/modules/defineModule';
import { ModuleRegistry, moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';
import {
    cutText, isJsonRpcRequest, isNotification, JSON_RPC_ERRORS, LATEST_MCP_PROTOCOL_VERSION, negotiateProtocolVersion, rpcError, rpcResult, textResult,
} from '@TenshiJS/mcp/McpProtocol';
import { bindTool, openApiPathOf, resolveRefs, routeCallOf, splitOperation } from '@TenshiJS/mcp/server/McpToolSchemas';
import { applicationDocument, catalogTools, inScope, promptsFor, resetMcpCatalog, toolDescriptor, toolsFor } from '@TenshiJS/mcp/server/McpCatalog';
import { authenticateMcpToken, bearerTokenOf, MCP_TOKEN_PREFIX, newMcpToken, scopeOf } from '@TenshiJS/mcp/server/McpTokens';
import { McpEndpoint, toolResultOf, McpCaller } from '@TenshiJS/mcp/server/McpEndpoint';
import { bridgeLine, runStdioBridge } from '@TenshiJS/mcp/server/McpStdioBridge';
import { inProcessIdentityOf, requestInProcess } from '@TenshiJS/helpers/InProcessRequest';
import { identityCan, identityOfUser, permissionCheckOf } from '@TenshiJS/rbac/UserIdentity';
import { APP_MODULES } from '@index/appModules';

const config = ConfigManager.getInstance().getConfig();
const ROOT = path.resolve(__dirname, '../..');
const document = JSON.parse(fs.readFileSync(path.join(ROOT, 'openapi.json'), 'utf8'));
const identity = { id: 'u-1', email: 'ana@example.com', role: 'client-role' };
const caller = (scope: string[] | null = null): McpCaller => ({
    tokenId: 7, identity, scope, context: { actorId: 'u-1', actorRole: 'client-role', ipAddress: '203.0.113.9', requestId: 'req-12345678' },
});

afterEach(() => {
    jest.restoreAllMocks();
    resetMcpCatalog();
});

describe('the protocol (JSON-RPC 2.0)', () => {
    it('knows a request, a notification and what is not one', () => {
        expect(isJsonRpcRequest({ jsonrpc: '2.0', id: 1, method: 'ping' })).toBe(true);
        expect(isJsonRpcRequest({ jsonrpc: '2.0', id: 'a', method: 'tools/call', params: { name: 'x' } })).toBe(true);
        expect(isJsonRpcRequest({ jsonrpc: '2.0', id: null, method: 'ping' })).toBe(true);
        for (const bad of [null, 'text', [], { jsonrpc: '1.0', method: 'ping' }, { jsonrpc: '2.0', method: '' }, { jsonrpc: '2.0', method: 'x', id: {} },
                           { jsonrpc: '2.0', method: 'x', params: [] }, { jsonrpc: '2.0', method: 'x', params: null }]) {
            expect(isJsonRpcRequest(bad)).toBe(false);
        }
        expect(isNotification({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBe(true);
        expect(isNotification({ jsonrpc: '2.0', id: 0, method: 'ping' })).toBe(false);
    });

    it('speaks the revision the client asks for when it knows it, else the newest', () => {
        expect(negotiateProtocolVersion('2025-03-26')).toBe('2025-03-26');
        expect(negotiateProtocolVersion('2024-11-05')).toBe('2024-11-05');
        expect(negotiateProtocolVersion('1999-01-01')).toBe(LATEST_MCP_PROTOCOL_VERSION);
        expect(negotiateProtocolVersion(undefined)).toBe('2025-06-18');
    });

    it('writes results, errors and texts', () => {
        expect(rpcResult(3, { ok: true })).toEqual({ jsonrpc: '2.0', id: 3, result: { ok: true } });
        expect(rpcError(3, -32602, 'bad')).toEqual({ jsonrpc: '2.0', id: 3, error: { code: -32602, message: 'bad' } });
        expect(rpcError(null, -32603, 'bad', { more: 1 }).error).toEqual({ code: -32603, message: 'bad', data: { more: 1 } });
        expect(textResult('hi')).toEqual({ content: [{ type: 'text', text: 'hi' }] });
        expect(textResult('no', true).isError).toBe(true);
        expect(cutText('abcdef', 3)).toBe('abc…(truncated)');
        expect(cutText('abc', 3)).toBe('abc');
    });
});

describe('the configuration MCP', () => {
    it('has safe defaults and keeps what is written', () => {
        const defaults = normalizeMcpConfig(undefined);
        expect(defaults).toEqual({
            ENCRYPTION_KEY: '',
            SERVER: { RATE_LIMIT: { ENABLED: true, MAX_REQUESTS: 60, WINDOW_SECONDS: 60 }, TOKEN_DAYS: 90, MAX_TOKENS_PER_USER: 10, TIMEOUT_MS: 120000, MAX_RESULT_CHARS: 100000, PUBLIC_URL: '' },
            CLIENT: { TIMEOUT_MS: 15000, MAX_RESPONSE_BYTES: 1_000_000, MAX_RESULT_CHARS: 8000, BLOCK_PRIVATE_NETWORKS: 'auto', ALLOWED_HOSTS: [] },
        });
        const written = normalizeMcpConfig({ ENCRYPTION_KEY: 'k', SERVER: { TOKEN_DAYS: 99999, RATE_LIMIT: { ENABLED: 'false' } },
            CLIENT: { BLOCK_PRIVATE_NETWORKS: 'false', ALLOWED_HOSTS: ['Internal.Example.com'] } });
        expect(written.SERVER.TOKEN_DAYS).toBe(3650);
        expect(written.SERVER.RATE_LIMIT.ENABLED).toBe(false);
        expect(written.CLIENT.BLOCK_PRIVATE_NETWORKS).toBe(false);
        expect(written.CLIENT.ALLOWED_HOSTS).toEqual(['internal.example.com']);
        expect(normalizeMcpConfig({ CLIENT: { BLOCK_PRIVATE_NETWORKS: true } }).CLIENT.BLOCK_PRIVATE_NETWORKS).toBe(true);
        expect(config.HTTP_REQUEST.REQUEST_WITHOUT_JWT).toEqual(expect.arrayContaining([...MCP_ROUTES_WITHOUT_JWT]));
        expect(config.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY).toEqual(expect.arrayContaining(['/mcp']));
    });

    it('warns in production when the SSRF protection of the external servers is off', () => {
        const production = { NODE_ENV: 'production' } as any;
        const on = { ...config, MODULES: { ...config.MODULES, mcp: true }, MCP: { ...config.MCP, CLIENT: { ...config.MCP.CLIENT, BLOCK_PRIVATE_NETWORKS: false } } } as any;
        expect(productionConfigWarnings(on, production).some(text => text.startsWith('MCP.CLIENT.BLOCK_PRIVATE_NETWORKS'))).toBe(true);
        expect(productionConfigWarnings({ ...on, MODULES: { ...on.MODULES, mcp: false } }, production).some(text => text.startsWith('MCP.'))).toBe(false);
    });
});

describe('the tools and prompts a module declares', () => {
    const base = { name: 'shop', version: '1.0.0', description: 'A shop' };
    const tool = { name: 'shop_list', description: 'The orders', operation: 'GET /orders', permission: 'order.get_all' };

    it('are checked when the module is defined', () => {
        const defined = defineModule({ ...base, mcpTools: [{ ...tool, readOnly: true, fixed: { page: 1 } }], mcpPrompts: [{ key: 'shop.reply', description: 'x', permission: 'order.get_all' }] });
        expect(defined.mcpTools).toEqual([expect.objectContaining({ name: 'shop_list', readOnly: true, fixed: { page: 1 } })]);
        expect(defined.mcpPrompts).toEqual([expect.objectContaining({ key: 'shop.reply' })]);
        expect(defineModule(base).mcpTools).toEqual([]);
        const bad: Array<[unknown, RegExp]> = [
            [{ mcpTools: 'x' }, /mcpTools must be a list/],
            [{ mcpTools: [{ ...tool, name: 'Bad Name' }] }, /the name must be lowercase/],
            [{ mcpTools: [tool, tool] }, /the name is repeated/],
            [{ mcpTools: [{ ...tool, description: ' ' }] }, /it needs a description/],
            [{ mcpTools: [{ ...tool, operation: 'GET orders' }] }, /operation must be "METHOD \/path"/],
            [{ mcpTools: [{ ...tool, operation: 'FETCH /orders' }] }, /operation must be/],
            [{ mcpTools: [{ ...tool, permission: 'Orders' }] }, /it needs the permission/],
            [{ mcpTools: [{ ...tool, readOnly: 'yes' }] }, /readOnly must be true or false/],
            [{ mcpTools: [{ ...tool, fixed: [1] }] }, /fixed must be an object/],
            [{ mcpTools: [{ ...tool, fixed: null }] }, /fixed must be an object/],
            [{ mcpPrompts: {} }, /mcpPrompts must be a list/],
            [{ mcpPrompts: [{ key: 'Bad Key', description: 'x', permission: 'a.b' }] }, /key must be a key of the registry/],
            [{ mcpPrompts: [{ key: 'a.b', description: '', permission: 'a.b' }] }, /it needs a description/],
            [{ mcpPrompts: [{ key: 'a.b', description: 'x', permission: 'x' }] }, /it needs a permission/],
        ];
        for (const [extra, message] of bad) {
            expect(() => defineModule({ ...base, ...(extra as any) })).toThrow(message);
        }
    });

    it('are offered only while their module is on, and two modules on cannot offer the same name', () => {
        const registry = new ModuleRegistry();
        const shop = defineModule({ ...base, enabledByDefault: true, mcpTools: [tool], mcpPrompts: [{ key: 'shop.reply', description: 'x', permission: 'a.b' }] });
        const other = defineModule({ ...base, name: 'other', mcpTools: [tool] });
        registry.register(shop, other);
        expect(registry.mcpTools().map(item => [item.name, item.declaredBy])).toEqual([['shop_list', 'shop']]);
        expect(registry.mcpPrompts().map(item => item.declaredBy)).toEqual(['shop']);
        expect(registry.problems({ ...config, MODULES: { ...config.MODULES, other: false } } as any).some(text => text.includes('MCP tool'))).toBe(false);
        expect(registry.problems({ ...config, MODULES: { ...config.MODULES, other: true } } as any))
            .toContain('the modules "shop" and "other" both offer the MCP tool "shop_list"');
    });

    it('every tool the modules of the application declare has its route in openapi.json (npm run contract)', () => {
        const declared = APP_MODULES.flatMap(module => module.mcpTools ?? []);
        // 3.1.22: the members, the roles and the invitation of the organization, and the documents of the sources
        expect(declared.map(item => item.name).sort()).toEqual(['ai_chat', 'ai_get_conversation', 'organization_invite', 'organization_members', 'organization_roles', 'rag_ask', 'rag_documents', 'rag_search', 'report_query']);
        for (const item of declared) {
            expect([item.name, bindTool(document, item) !== null]).toEqual([item.name, true]);
        }
        expect(APP_MODULES.flatMap(module => module.mcpPrompts ?? []).map(item => item.key)).toEqual(['ai.task_extractor']);
    });
});

describe('the input of a tool, from the OpenAPI document', () => {
    const doc = {
        components: { schemas: {
            NoteInput: { type: 'object', properties: { title: { type: 'string' }, body: { $ref: '#/components/schemas/Text' } } },
            Text: { type: 'string', maxLength: 10 },
            Loop: { type: 'object', properties: { next: { $ref: '#/components/schemas/Loop' } } },
        } },
        paths: {
            '/notes/{id}': {
                put: {
                    parameters: [
                        { name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: 'The note' },
                        { name: 'notify', in: 'query', schema: { type: 'boolean' } },
                        { name: 'strict', in: 'query', required: true, schema: { type: 'boolean' } },
                        { name: 'X-Trace', in: 'header', schema: { type: 'string' } },
                        { in: 'query' },
                    ],
                    requestBody: { required: true, content: { 'application/json': { schema: {
                        allOf: [{ $ref: '#/components/schemas/NoteInput' }, { type: 'object', required: ['title'], properties: { id: { type: 'integer' }, mode: { type: 'string' } } }],
                    } } } },
                },
                get: { parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }] },
            },
            '/bulk': { post: { requestBody: { required: true, content: { 'application/json': { schema: { type: 'array', items: { type: 'string' } } } } } } },
            '/loose': { post: { requestBody: { content: { 'application/json': { schema: { type: 'array' } } } } } },
        },
    };

    it('splits the operation and writes the path both ways', () => {
        expect(splitOperation('PUT /notes/{id}')).toEqual({ method: 'put', path: '/notes/:id' });
        expect(splitOperation(' get  /notes/:id ')).toEqual({ method: 'get', path: '/notes/:id' });
        expect(openApiPathOf('/a/:id/b/:x')).toBe('/a/{id}/b/{x}');
    });

    it('resolves the references (a cycle and a reference out of the document end as {})', () => {
        expect(resolveRefs({ $ref: '#/components/schemas/Text' }, doc)).toEqual({ type: 'string', maxLength: 10 });
        expect(resolveRefs({ $ref: '#/components/schemas/Missing' }, doc)).toEqual({});
        expect(resolveRefs({ $ref: 'https://example.com/x.json' }, doc)).toEqual({});
        expect(resolveRefs([{ $ref: '#/components/schemas/Text' }, 1], doc)).toEqual([{ type: 'string', maxLength: 10 }, 1]);
        let node = resolveRefs({ $ref: '#/components/schemas/Loop' }, doc);
        let depth = 0;
        while (node?.properties?.next) { node = node.properties.next; depth++; }
        expect(depth).toBeLessThanOrEqual(9);
        expect(node).toEqual({});
    });

    it('puts the path, the query and the body in one object; fixed values are hidden; a parameter wins over a field', () => {
        const binding = bindTool(doc, { operation: 'PUT /notes/:id', fixed: { mode: 'fast' } })!;
        expect(binding).toEqual(expect.objectContaining({ method: 'put', path: '/notes/:id', pathParams: ['id'], queryParams: ['notify', 'strict'], hasBody: true, bodyAsArgument: false }));
        expect(binding.inputSchema).toEqual({
            type: 'object', additionalProperties: false,
            properties: {
                id: { type: 'string', description: 'The note' }, notify: { type: 'boolean' }, strict: { type: 'boolean' },
                title: { type: 'string' }, body: { type: 'string', maxLength: 10 },
            },
            required: ['id', 'strict', 'title'],
        });
        expect(bindTool(doc, { operation: 'DELETE /notes/:id' })).toBeNull();
        expect(bindTool(doc, { operation: 'GET /missing' })).toBeNull();
        expect(bindTool({}, { operation: 'GET /missing' })).toBeNull();
        const get = bindTool(doc, { operation: 'GET /notes/{id}' })!;
        expect(get.hasBody).toBe(false);
        expect(get.inputSchema.required).toEqual(['id']);
    });

    it('3.1.22: a field of the body that is also a filter of the query goes in the body', () => {
        const invites = { paths: { '/invites': { post: {
            parameters: [{ name: 'role_code', in: 'query', required: true, schema: { type: 'string', description: 'A filter' } }, { name: 'sort', in: 'query', schema: { type: 'string' } }],
            requestBody: { content: { 'application/json': { schema: { type: 'object', required: ['email'], properties: { email: { type: 'string' }, role_code: { type: 'string' } } } } } },
        } } } };
        const binding = bindTool(invites, { operation: 'POST /invites' })!;
        expect(binding.queryParams).toEqual(['sort']);
        expect(binding.inputSchema.properties!.role_code).toEqual({ type: 'string' });
        expect(binding.inputSchema.required).toEqual(['email']);
        expect(routeCallOf(binding, { email: 'a@example.com', role_code: 'admin' }))
            .toEqual({ method: 'post', path: '/invites', query: {}, body: { email: 'a@example.com', role_code: 'admin' } });
    });

    it('a body that is not an object is the argument "body"', () => {
        const bulk = bindTool(doc, { operation: 'POST /bulk' })!;
        expect(bulk.bodyAsArgument).toBe(true);
        expect(bulk.inputSchema.properties!.body).toEqual({ type: 'array', items: { type: 'string' }, description: 'The body of the request' });
        expect(bulk.inputSchema.required).toEqual(['body']);
        expect(bindTool(doc, { operation: 'POST /loose' })!.inputSchema.required).toBeUndefined();
        expect(routeCallOf(bulk, { body: ['a', 'b'] })).toEqual({ method: 'post', path: '/bulk', query: {}, body: ['a', 'b'] });
    });

    it('builds the request of the route from the arguments and the fixed values', () => {
        const binding = bindTool(doc, { operation: 'PUT /notes/:id', fixed: { mode: 'fast' } })!;
        expect(routeCallOf(binding, { id: 'a/b', notify: true, strict: false, title: 'T' }, { mode: 'fast' })).toEqual({
            method: 'put', path: '/notes/a%2Fb', query: { notify: 'true', strict: 'false' }, body: { title: 'T', mode: 'fast' },
        });
        const get = bindTool(doc, { operation: 'GET /notes/:id' })!;
        expect(routeCallOf(get, { id: 5 })).toEqual({ method: 'get', path: '/notes/5', query: {}, body: undefined });
        const withObject = { ...binding, queryParams: ['filter'] };
        expect(routeCallOf(withObject, { id: 'x', filter: { a: 1 }, other: null }).query).toEqual({ filter: '{"a":1}' });
        expect(routeCallOf(get, {}).path).toBe('/notes/');
    });
});

describe('the catalog: only the declared tools of the modules that are on, for a user who may use them', () => {
    it('binds the declared tools of the application to openapi.json, and leaves out (once warned) one without its route', () => {
        const names = catalogTools().map(item => item.name).sort();
        // The tools of the organizations only while that module is active (TENANCY.MODE = multi)
        const organizationTools = moduleRegistry.isActive('organizations') ? ['organization_invite', 'organization_members', 'organization_roles'] : [];
        expect(names).toEqual(['ai_chat', 'ai_get_conversation', ...organizationTools, 'rag_ask', 'rag_documents', 'rag_search', 'report_query']);
        const chat = catalogTools().find(item => item.name === 'ai_chat')!;
        expect(chat.binding.inputSchema.properties).toEqual(expect.objectContaining({ message: expect.objectContaining({ type: 'string' }) }));
        expect(chat.binding.inputSchema.properties!.stream).toBeUndefined();
        expect(applicationDocument()).toBe(applicationDocument());

        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        jest.spyOn(moduleRegistry, 'mcpTools').mockReturnValue([{ name: 'ghost', description: 'x', operation: 'GET /ghost', permission: 'a.b', declaredBy: 'test' }]);
        expect(catalogTools()).toEqual([]);
        expect(catalogTools()).toEqual([]);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0][0])).toContain('npm run contract');
    });

    it('without the document no tool is offered', () => {
        const file = config.OPENAPI.FILE;
        config.OPENAPI.FILE = 'missing-openapi-for-a-test.json';
        jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            resetMcpCatalog();
            expect(applicationDocument()).toBeNull();
            expect(catalogTools()).toEqual([]);
        } finally {
            config.OPENAPI.FILE = file;
        }
    });

    it('filters by the permissions of the role and the scope of the token', async () => {
        // report_query writes its words for each person from the database (3.1.25): test/e2e/Reports.e2e.test.ts
        jest.spyOn(getPermissionService(), 'check').mockImplementation(async (_role, key) => ({ allowed: key !== 'rag.create' && key !== 'report.use', scope: 'all' } as any));
        // The tools of the organization need an active organization (this identity has none)
        expect((await toolsFor(identity, null)).map(item => item.name)).toEqual(['ai_chat', 'ai_get_conversation', 'rag_documents', 'rag_search']);
        expect((await toolsFor(identity, ['rag_search', 'rag_ask'])).map(item => item.name)).toEqual(['rag_search']);
        expect(inScope(null, 'x')).toBe(true);
        expect(inScope(['y'], 'x')).toBe(false);
        expect((await promptsFor(identity)).map(item => item.key)).toEqual(['ai.task_extractor']);
        expect(await identityCan(null, 'ai.create')).toBe(false);
        const search = (await toolsFor(identity, null)).find(item => item.name === 'rag_search')!;
        expect(toolDescriptor(search)).toEqual({
            name: 'rag_search', description: expect.any(String), inputSchema: search.binding.inputSchema,
            annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
        });
        expect(toolDescriptor((await toolsFor(identity, null))[0]).annotations).toEqual({ readOnlyHint: false, destructiveHint: true, openWorldHint: false });
    });
});

describe('the MCP tokens', () => {
    it('are "tmcp_" + 43 random characters; only their hash and their start are kept', () => {
        const { secret, hash, prefix } = newMcpToken();
        expect(secret).toMatch(/^tmcp_[A-Za-z0-9_-]{43}$/);
        expect(hash).toMatch(/^[0-9a-f]{64}$/);
        expect(prefix).toBe(secret.slice(0, 12));
        expect(newMcpToken().secret).not.toBe(secret);
        expect(MCP_TOKEN_PREFIX).toBe('tmcp_');
    });

    it('come in the Authorization header as Bearer', () => {
        const { secret } = newMcpToken();
        expect(bearerTokenOf(`Bearer ${secret}`)).toBe(secret);
        expect(bearerTokenOf(`bearer   ${secret}`)).toBe(secret);
        expect(bearerTokenOf([`Bearer ${secret}`])).toBe(secret);
        for (const bad of [undefined, '', secret, 'Bearer header.payload.signature', `Bearer ${secret}x`, `Basic ${secret}`]) {
            expect(bearerTokenOf(bad)).toBeNull();
        }
    });

    it('have a scope of tools, or none (every tool of the user); a scope that cannot be read gives nothing', () => {
        expect(scopeOf({ tools: null })).toBeNull();
        expect(scopeOf({ tools: '["a","b",3]' })).toEqual(['a', 'b']);
        expect(scopeOf({ tools: '{"a":1}' })).toEqual([]);
        expect(scopeOf({ tools: 'not json' })).toEqual([]);
    });

    it('are checked on every request: unknown, revoked, expired, a user who cannot act, the permission mcp.connect', async () => {
        const { secret, hash } = newMcpToken();
        const now = new Date('2026-11-29T12:00:00Z');
        const token: any = { id: 3, user_id: 'u-1', organization_id: null, token_hash: hash, tools: '["ai_chat"]', revoked_date: null,
            expires_at: new Date('2026-12-29T00:00:00Z'), created_date: new Date('2026-11-01T00:00:00Z'), last_used_at: null };
        const user: any = { id: 'u-1', email: 'ana@example.com', user_name: 'ana', role_code: 'client-role', account_status: 'active', is_deleted: 0, sessions_valid_after: null };
        const updates: any[] = [];
        const manager: any = {
            findOne: async (_entity: unknown, options: any) => (options.where.token_hash === hash ? { ...token } : null),
            query: async () => [user],
            update: async (_entity: unknown, where: unknown, values: unknown) => { updates.push([where, values]); },
        };
        const check = jest.spyOn(getPermissionService(), 'check').mockResolvedValue({ allowed: true, scope: 'all' } as any);

        expect(await authenticateMcpToken(undefined, now, manager)).toEqual({ ok: false, reason: 'missing', tokenPrefix: null });
        expect(await authenticateMcpToken(`Bearer ${newMcpToken().secret}`, now, manager)).toEqual(expect.objectContaining({ ok: false, reason: 'unknown' }));
        const ok = await authenticateMcpToken(`Bearer ${secret}`, now, manager);
        expect(ok).toEqual(expect.objectContaining({ ok: true, scope: ['ai_chat'], identity: { id: 'u-1', email: 'ana@example.com', role: 'client-role', user_name: 'ana' } }));
        expect(updates).toEqual([[{ id: 3 }, { last_used_at: now }]]);
        // Used a moment ago: the last use is not written again
        token.last_used_at = new Date(now.getTime() - 1000);
        await authenticateMcpToken(`Bearer ${secret}`, now, manager);
        expect(updates).toHaveLength(1);

        token.expires_at = now;
        expect(await authenticateMcpToken(`Bearer ${secret}`, now, manager)).toEqual(expect.objectContaining({ ok: false, reason: 'expired' }));
        token.expires_at = new Date('2026-12-29T00:00:00Z');
        token.revoked_date = now;
        expect(await authenticateMcpToken(`Bearer ${secret}`, now, manager)).toEqual(expect.objectContaining({ ok: false, reason: 'revoked' }));
        token.revoked_date = null;
        user.account_status = 'suspended';
        expect(await authenticateMcpToken(`Bearer ${secret}`, now, manager)).toEqual(expect.objectContaining({ ok: false, reason: 'user_inactive' }));
        user.account_status = 'active';
        // The user closed all its sessions after the token was created
        user.sessions_valid_after = Math.floor(new Date('2026-11-10T00:00:00Z').getTime() / 1000);
        expect(await authenticateMcpToken(`Bearer ${secret}`, now, manager)).toEqual(expect.objectContaining({ ok: false, reason: 'user_inactive' }));
        user.sessions_valid_after = Math.floor(new Date('2026-10-10T00:00:00Z').getTime() / 1000);
        check.mockResolvedValue({ allowed: false, scope: null } as any);
        expect(await authenticateMcpToken(`Bearer ${secret}`, now, manager)).toEqual(expect.objectContaining({ ok: false, reason: 'no_permission' }));
    });
});

describe('the identity of a user without a JWT', () => {
    it('is read again from the database: missing, deleted, not active, sessions closed; the check of a run asks once', async () => {
        const rows: any[] = [{ id: 'u-1', email: 'a@example.com', user_name: null, role_code: 'r', account_status: 'active', is_deleted: 0, sessions_valid_after: null }];
        const manager: any = { query: jest.fn(async () => rows) };
        expect(await identityOfUser('u-1', 'org-ignored-in-single-mode', { manager })).toEqual({ id: 'u-1', email: 'a@example.com', role: 'r' });
        rows[0].is_deleted = 1;
        expect(await identityOfUser('u-1', null, { manager })).toBeNull();
        rows.length = 0;
        expect(await identityOfUser('u-1', null, { manager })).toBeNull();

        const check = jest.spyOn(getPermissionService(), 'check').mockResolvedValue({ allowed: true, scope: 'all' } as any);
        expect(await permissionCheckOf(null, null)('mcp.use_tools')).toBe(false);
        expect(check).not.toHaveBeenCalled();
    });
});

describe('the answer of a tool: the data of the route, or why it failed', () => {
    it('reads the envelope of Tenshi', () => {
        expect(toolResultOf(200, { status: { message: 'Success' }, data: { a: 1 }, info: 'ok' }, 100)).toEqual(textResult('{"a":1}'));
        expect(toolResultOf(200, { data: [1], pagination: { total: 1 } }, 100)).toEqual(textResult('{"data":[1],"pagination":{"total":1}}'));
        expect(toolResultOf(200, 'plain text', 100)).toEqual(textResult('plain text'));
        expect(toolResultOf(204, null, 100)).toEqual(textResult('null'));
        expect(toolResultOf(200, { data: 'x'.repeat(50) }, 10).content[0].text).toBe(`${'x'.repeat(10)}…(truncated)`);
        expect(toolResultOf(402, { status: { message: 'Payment Required' }, data: null, info: 'Not enough AI credits' }, 200))
            .toEqual(textResult('The route answered 402 (Payment Required: Not enough AI credits)', true));
        expect(toolResultOf(404, { status: { message: 'Not Found' }, info: null }, 200)).toEqual(textResult('The route answered 404 (Not Found)', true));
        expect(toolResultOf(500, 'boom', 200)).toEqual(textResult('The route answered 500 (boom)', true));
        expect(toolResultOf(500, null, 200)).toEqual(textResult('The route answered 500', true));
    });
});

describe('the endpoint: one JSON-RPC message', () => {
    const app = express();
    const endpoint = new McpEndpoint(app);
    const allow = () => jest.spyOn(getPermissionService(), 'check').mockResolvedValue({ allowed: true, scope: 'all' } as any);

    it('answers initialize, ping, notifications and unknown methods', async () => {
        expect(await endpoint.handle([{ jsonrpc: '2.0', id: 1, method: 'ping' }], caller())).toEqual(expect.objectContaining({ id: null, error: expect.objectContaining({ code: JSON_RPC_ERRORS.INVALID_REQUEST }) }));
        expect(await endpoint.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }, caller())).toBeNull();
        const init = await endpoint.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, caller());
        expect(init!.result).toEqual(expect.objectContaining({
            protocolVersion: '2025-03-26', capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
            serverInfo: { name: expect.any(String), version: expect.any(String) },
        }));
        expect(await endpoint.handle({ jsonrpc: '2.0', id: 'p', method: 'ping' }, caller())).toEqual({ jsonrpc: '2.0', id: 'p', result: {} });
        expect((await endpoint.handle({ jsonrpc: '2.0', id: 2, method: 'resources/list' }, caller()))!.error!.code).toBe(JSON_RPC_ERRORS.METHOD_NOT_FOUND);
    });

    it('lists the tools of the user, and refuses an unknown tool, a tool out of the scope or of the permissions, and bad arguments', async () => {
        const check = allow();
        const listed = await endpoint.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, caller(['rag_search']));
        expect(listed!.result.tools.map((item: any) => item.name)).toEqual(['rag_search']);
        const call = (name: string, args: unknown, scope: string[] | null = null) =>
            endpoint.handle({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args as any } }, caller(scope));
        const audit = jest.spyOn(require('@TenshiJS/audit/AuditRecorder'), 'recordAudit').mockResolvedValue(undefined);
        expect((await call('nope', {}))!.error).toEqual({ code: JSON_RPC_ERRORS.INVALID_PARAMS, message: 'Unknown tool: nope' });
        expect((await call('ai_chat', {}, ['rag_search']))!.error!.code).toBe(JSON_RPC_ERRORS.FORBIDDEN);
        check.mockResolvedValue({ allowed: false, scope: null } as any);
        expect((await call('ai_chat', { message: 'hi' }))!.error).toEqual({ code: JSON_RPC_ERRORS.FORBIDDEN, message: 'You do not have the permission ai.create that the tool ai_chat needs' });
        expect(audit.mock.calls.map(([entry]: any) => [entry.action, entry.changes.reason, entry.security])).toEqual([
            ['mcp.tool_denied', 'scope', true], ['mcp.tool_denied', 'permission', true],
        ]);
        check.mockResolvedValue({ allowed: true, scope: 'all' } as any);
        expect((await call('ai_chat', [1]))!.error!.message).toBe('arguments must be an object');
        const invalid = await call('ai_chat', { message: 5, extra: true });
        expect(invalid!.error!.code).toBe(JSON_RPC_ERRORS.INVALID_PARAMS);
        expect(invalid!.error!.message).toContain('$.message: must be string');
        expect(invalid!.error!.message).toContain('$.extra: is not allowed');
    });

    it('runs the route in process and audits the call (also a route that does not answer in time)', async () => {
        allow();
        const audit = jest.spyOn(require('@TenshiJS/audit/AuditRecorder'), 'recordAudit').mockResolvedValue(undefined);
        const seen: any[] = [];
        const routes = express();
        routes.post('/rag/search', (req, res) => { seen.push({ identity: inProcessIdentityOf(req), body: req.body, ip: req.ip }); res.status(200).json({ data: { hits: [] } }); });
        routes.post('/rag/ask', () => { /* never answers */ });
        const server = new McpEndpoint(routes);
        const answer = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'rag_search', arguments: { query: 'refunds', k: 2 } } }, caller());
        expect(answer!.result).toEqual(textResult('{"hits":[]}'));
        expect(seen).toEqual([{ identity, body: { query: 'refunds', k: 2 }, ip: '203.0.113.9' }]);
        const timeout = config.MCP.SERVER.TIMEOUT_MS;
        config.MCP.SERVER.TIMEOUT_MS = 50;
        try {
            const late = await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'rag_ask', arguments: { question: 'x' } } }, caller());
            expect(late!.result.isError).toBe(true);
            expect(late!.result.content[0].text).toContain('did not answer in 50 ms');
        } finally {
            config.MCP.SERVER.TIMEOUT_MS = timeout;
        }
        expect(audit.mock.calls.map(([entry]: any) => [entry.action, entry.changes.status, entry.changes.ok, entry.changes.arguments])).toEqual([
            ['mcp.tool_called', 200, true, ['k', 'query']], ['mcp.tool_called', 504, false, ['question']],
        ]);
    });

    it('lists and renders the prompts of the registry the user may read', async () => {
        const check = allow();
        const listed = await endpoint.handle({ jsonrpc: '2.0', id: 1, method: 'prompts/list' }, caller());
        expect(listed!.result.prompts).toEqual([{ name: 'ai.task_extractor', description: expect.any(String), arguments: [] }]);
        const got = await endpoint.handle({ jsonrpc: '2.0', id: 2, method: 'prompts/get', params: { name: 'ai.task_extractor' } }, caller());
        expect(got!.result.messages).toEqual([{ role: 'user', content: { type: 'text', text: expect.stringContaining('You extract ONE task') } }]);
        expect((await endpoint.handle({ jsonrpc: '2.0', id: 3, method: 'prompts/get', params: { name: 'ai.task_extractor', arguments: [] } }, caller()))!.error!.message)
            .toBe('arguments must be an object');
        expect((await endpoint.handle({ jsonrpc: '2.0', id: 4, method: 'prompts/get', params: { name: 'x.y' } }, caller()))!.error!.message).toBe('Unknown prompt: x.y');
        check.mockResolvedValue({ allowed: false, scope: null } as any);
        expect((await endpoint.handle({ jsonrpc: '2.0', id: 5, method: 'prompts/list' }, caller()))!.result.prompts).toEqual([]);
    });

    it('a prompt without a published version is not listed; a missing variable is an error of the arguments; a failure answers a reference', async () => {
        allow();
        jest.spyOn(moduleRegistry, 'mcpPrompts').mockReturnValue([
            { key: 'nothing.here', description: 'x', permission: 'a.b', declaredBy: 'test' },
            { key: 'ai.task_extractor', description: 'x', permission: 'a.b', declaredBy: 'test' },
        ]);
        const listed = await endpoint.handle({ jsonrpc: '2.0', id: 1, method: 'prompts/list' }, caller());
        expect(listed!.result.prompts.map((item: any) => item.name)).toEqual(['ai.task_extractor']);
        const registry = require('@TenshiJS/ai/prompts/PromptRegistry');
        const { PromptError } = require('@TenshiJS/ai/prompts/PromptTemplate');
        jest.spyOn(registry.prompts, 'get').mockReturnValue({ render: async () => { throw new PromptError('missing_variables', 'The prompt needs topic'); } });
        expect((await endpoint.handle({ jsonrpc: '2.0', id: 2, method: 'prompts/get', params: { name: 'ai.task_extractor' } }, caller()))!.error)
            .toEqual({ code: JSON_RPC_ERRORS.INVALID_PARAMS, message: 'The prompt needs topic' });
        registry.prompts.get.mockReturnValue({ render: async () => { throw new Error('database down'); } });
        const failed = await endpoint.handle({ jsonrpc: '2.0', id: 3, method: 'prompts/get', params: { name: 'ai.task_extractor' } }, caller());
        expect(failed!.error!.code).toBe(JSON_RPC_ERRORS.INTERNAL_ERROR);
        expect(failed!.error!.message).toMatch(/^The request failed\. Error reference: /);
        expect(failed!.error!.message).not.toContain('database down');
    });
});

describe('a request in process', () => {
    const app = express();
    app.use(express.json());
    app.get('/echo/:id', (req, res) => res.json({ id: req.params.id, query: req.query, who: inProcessIdentityOf(req), requestId: req.headers['x-request-id'] ?? null }));
    app.post('/text', (req, res) => res.type('text').send(`got ${JSON.stringify(req.body)}`));
    app.post('/broken-json', (req, res) => { res.setHeader('Content-Type', 'application/json'); res.write('{"half":'); res.end(); });
    app.get('/bytes', (req, res) => { res.setHeader('Content-Type', 'application/octet-stream'); res.write(Buffer.from('ab')); res.end(Buffer.from('c')); });

    it('runs the route with the identity, the query and the body, and reads JSON or text', async () => {
        const identityOfCall = { id: 'u-9', email: 'x@example.com', role: 'r' };
        const answer = await requestInProcess(app, { method: 'get', path: '/echo/5', query: { a: '1' }, identity: identityOfCall, ipAddress: '203.0.113.1', requestId: 'req-abcdefgh' }, 1000);
        expect(answer).toEqual({ status: 200, contentType: expect.stringContaining('application/json'),
            body: { id: '5', query: { a: '1' }, who: identityOfCall, requestId: 'req-abcdefgh' } });
        const text = await requestInProcess(app, { method: 'POST', path: '/text', body: { b: 2 }, identity: identityOfCall, ipAddress: '1.2.3.4', requestId: 'x' }, 1000);
        expect(text).toEqual({ status: 200, contentType: expect.stringContaining('text/plain'), body: 'got {"b":2}' });
        const broken = await requestInProcess(app, { method: 'POST', path: '/broken-json', identity: identityOfCall, ipAddress: '1.2.3.4' }, 1000);
        expect(broken.body).toBe('{"half":');
        expect((await requestInProcess(app, { method: 'GET', path: '/bytes', identity: identityOfCall, ipAddress: '1.2.3.4' }, 1000)).body).toBe('abc');
    });

    it('nothing a client sends gives an identity; an app that answers nothing gives 404', async () => {
        expect(inProcessIdentityOf({ headers: { 'x-identity': 'admin' } } as any)).toBeNull();
        const empty = express();
        expect(await requestInProcess(empty, { method: 'GET', path: '/x', identity, ipAddress: '1.2.3.4' }, 1000)).toEqual({ status: 404, contentType: '', body: null });
        const failing = express();
        failing.use((_req, _res, next) => next(new Error('boom')));
        const answer = await requestInProcess(failing, { method: 'GET', path: '/x', identity, ipAddress: '1.2.3.4' }, 1000);
        expect(answer.status).toBe(500);
    });
});

describe('the stdio bridge for development', () => {
    const options = (fetch: any) => ({ url: 'http://localhost:3000/mcp', token: 'tmcp_test', fetch });
    const answer = (status: number, text: string) => ({ status, text: async () => text });

    it('sends each line with the token of the environment and writes each answer as one line', async () => {
        const fetch = jest.fn(async () => answer(200, '{\n "jsonrpc": "2.0", "id": 1, "result": {}\n}'));
        expect(await bridgeLine('{"jsonrpc":"2.0","id":1,"method":"ping"}', options(fetch))).toBe('{"jsonrpc":"2.0","id":1,"result":{}}');
        expect(fetch).toHaveBeenCalledWith('http://localhost:3000/mcp', expect.objectContaining({
            method: 'POST', headers: expect.objectContaining({ Authorization: 'Bearer tmcp_test' }),
        }));
        expect(await bridgeLine('   ', options(fetch))).toBeNull();
        expect(JSON.parse((await bridgeLine('{not json', options(fetch)))!).error.code).toBe(JSON_RPC_ERRORS.PARSE_ERROR);
        expect(await bridgeLine('{"jsonrpc":"2.0","method":"notifications/initialized"}', options(async () => answer(202, '')))).toBeNull();
        const refused = JSON.parse((await bridgeLine('{"jsonrpc":"2.0","id":"a","method":"ping"}', options(async () => answer(404, '{"status":{}}'))))!);
        expect(refused).toEqual({ jsonrpc: '2.0', id: 'a', error: { code: JSON_RPC_ERRORS.INTERNAL_ERROR, message: 'Tenshi answered 404' } });
        expect(JSON.parse((await bridgeLine('{"id":2}', options(async () => answer(502, 'Bad gateway'))))!).id).toBe(2);
        const down = JSON.parse((await bridgeLine('{"jsonrpc":"2.0","id":3,"method":"ping"}', options(async () => { throw new Error('ECONNREFUSED'); })))!);
        expect(down.error.message).toContain('Tenshi cannot be reached at http://localhost:3000/mcp: ECONNREFUSED');
        expect(JSON.parse((await bridgeLine('[1]', options(async () => answer(500, 'oops'))))!).id).toBeNull();
    });

    it('reads the input until it ends', async () => {
        const input = new PassThrough();
        const output = new PassThrough();
        const written: string[] = [];
        output.on('data', chunk => written.push(String(chunk)));
        const done = runStdioBridge({ ...options(async () => answer(200, '{"jsonrpc":"2.0","id":1,"result":{}}')), input, output });
        input.end('{"jsonrpc":"2.0","id":1,"method":"ping"}\n\n');
        await done;
        expect(written.join('')).toBe('{"jsonrpc":"2.0","id":1,"result":{}}\n');
    });
});
