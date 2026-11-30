import ts from 'typescript';
import path from 'path';
import { exampleOf, pathVariable, postmanFromOpenApi } from '../../automation/PostmanFromOpenApi';
import { clientFromOpenApi, tsType } from '../../automation/TypeScriptClient';
import { TenshiApiError, TenshiClient } from '../../client/tenshi-client';

/*
    The generators that start from the OpenAPI document: the Postman collection with its environment
    (automation/PostmanFromOpenApi.ts) and the TypeScript client (automation/TypeScriptClient.ts), on a
    small document, and the client of the application run against a fake fetch.
    Their output for the real routes is checked in test/e2e/OpenApiContract.e2e.test.ts.
*/

const ROOT = path.resolve(__dirname, '../..');

const document = {
    openapi: '3.1.0',
    info: { title: 'Shop API', description: 'The shop' },
    servers: [{ url: 'http://shop.test' }],
    tags: [{ name: 'orders', description: 'Orders' }],
    paths: {
        '/orders/{id}': {
            get: {
                operationId: 'getOrdersById', summary: 'One order', tags: ['orders'],
                parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                security: [{ bearerAuth: [], apiKeyAuth: [] }],
                responses: { '200': { content: { 'application/json': { schema: { type: 'object', properties: { data: { $ref: '#/components/schemas/Order' } } } } } } },
            },
        },
        '/orders': {
            get: {
                operationId: 'getOrders', tags: ['orders'], description: 'The list',
                parameters: [
                    { name: 'page', in: 'query', required: false, schema: { type: 'integer' } },
                    { name: 'id', in: 'query', required: true, schema: { type: 'string' } },
                    { name: 'status', in: 'query', required: true, schema: { type: 'string' } },
                ],
                security: [],
                responses: { '200': { content: { 'application/json': { schema: { type: 'object', properties: { data: { type: 'array', items: { $ref: '#/components/schemas/Order' } } } } } } } },
            },
            post: {
                operationId: 'postOrders', summary: 'Create an order',
                parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' }, example: '{{my_key}}' }, { name: 'X-Plain', in: 'header', required: false, schema: { type: 'string' } }],
                requestBody: { required: true, content: { 'application/json': { schema: { allOf: [{ $ref: '#/components/schemas/OrderInput' }, { type: 'object', required: ['title'] }] } } } },
                security: [{ bearerAuth: [] }],
                responses: { '200': { content: { 'application/json': { schema: { type: 'object', properties: { data: { $ref: '#/components/schemas/Order' } } } } } } },
            },
        },
        '/orders/{id}/receipt': {
            post: {
                operationId: 'postOrdersByIdReceipt', summary: 'Upload a receipt', tags: ['orders'],
                parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                requestBody: { required: true, content: { 'multipart/form-data': { schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' }, note: { type: 'string' } } } } } },
                responses: { '200': { content: { 'application/json': { schema: { type: 'object', properties: { data: { type: 'array', items: { type: ['string', 'null'] } } } } } } } },
            },
        },
        '/users/{id}/sessions/{sessionId}': {
            delete: { operationId: 'deleteUsersByIdSessionsBySessionId', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'sessionId', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Success' } } },
        },
        '/status': { head: { operationId: 'headStatus', responses: {} }, options: { operationId: 'optionsStatus', responses: {} } },
        '/me': { put: { operationId: 'putMe', tags: ['me'], requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { when: { type: 'string', format: 'date-time' }, day: { type: 'string', format: 'date' }, on: { type: 'boolean' }, n: { type: 'integer' }, any: {}, deep: { type: 'object', properties: { a: { type: 'array', items: { type: 'number' } } } } } } } } }, responses: {} } },
    },
    components: {
        schemas: {
            Order: { type: 'object', properties: { id: { type: 'integer' }, title: { type: 'string', maxLength: 10 }, price: { type: ['number', 'null'] }, 'x-odd': {}, tags: { type: 'array', items: { type: 'string' } } } },
            OrderInput: { type: 'object', properties: { title: { type: 'string' }, price: { type: ['number', 'null'] }, mix: { anyOf: [{ type: 'string' }, { type: 'null' }] } } },
            Plain: { type: 'object', additionalProperties: true },
            ApiStatus: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } },
            Pagination: { type: 'object', required: ['total'], properties: { total: { type: 'integer' } } },
        },
    },
};

describe('pathVariable', () => {
    it('names the id after the thing before it and the other parameters after themselves', () => {
        expect(pathVariable('/orders/{id}', 'id')).toBe('order_id');
        expect(pathVariable('/payments/{id}/proofs/{proofId}', 'id')).toBe('payment_id');
        expect(pathVariable('/payments/{id}/proofs/{proofId}', 'proofId')).toBe('proof_id');
        expect(pathVariable('/me/payments/{id}', 'id')).toBe('payment_id');
        expect(pathVariable('/me/sessions/{id}', 'id')).toBe('session_id');
        expect(pathVariable('/users/{id}/sessions', 'id')).toBe('user_id');
        expect(pathVariable('/{id}', 'id')).toBe('item_id');
        expect(pathVariable('/active_user/{registerToken}', 'registerToken')).toBe('register_token');
    });
});

describe('exampleOf', () => {
    it('makes a value of every kind of schema; text says which field to fill in', () => {
        expect(exampleOf(document, { $ref: '#/components/schemas/Order' })).toEqual({ id: 0, title: '<title>', price: 0, 'x-odd': null, tags: ['<tags>'] });
        expect(exampleOf(document, { type: 'string', format: 'date-time' })).toBe('2026-01-01T00:00:00.000Z');
        expect(exampleOf(document, { type: 'string', format: 'date' })).toBe('2026-01-01');
        expect(exampleOf(document, { type: 'boolean' })).toBe(false);
        expect(exampleOf(document, { type: 'string', example: 'given' })).toBe('given');
        expect(exampleOf(document, { allOf: [{ $ref: '#/components/schemas/OrderInput' }, { type: 'object', required: ['title'] }] }))
            .toEqual({ title: '<title>', price: 0, mix: null });
        expect(exampleOf(document, undefined)).toBeNull();
        expect(exampleOf(document, { $ref: '#/components/schemas/Missing' })).toBeNull();
        // A schema that refers to itself ends
        const loop = { components: { schemas: { Node: { type: 'object', properties: { next: { $ref: '#/components/schemas/Node' } } } } } };
        expect(JSON.stringify(exampleOf(loop, { $ref: '#/components/schemas/Node' }))).toContain('null');
    });
});

describe('postmanFromOpenApi', () => {
    const { collection, environment } = postmanFromOpenApi(document, {
        variables: { host: 'http://own.test', my_key: '' },
        operations: {
            'GET /orders/{id}': { name: 'Read it', description: 'Mine', headers: { 'x-extra': '1' }, body: { a: 1 }, test: ['pm.test("x")'], prerequest: ['console.log(1)'] },
            'POST /orders': { body: 'raw text' },
        },
        folders: [{
            name: 'Run it',
            description: 'Many times',
            items: [{ name: 'Pay', method: 'post', path: '/orders/{{order_id}}/pay', query: { dry: 'true' }, headers: { 'Idempotency-Key': '{{k}}' }, body: { ok: true }, test: ['pm.test("y")'] }],
            folders: [{ name: 'Inner', items: [{ name: 'Look', method: 'get', path: '/orders' }] }],
        }],
    });
    const flat = (items: any[]): any[] => items.flatMap(item => (item.item ? flat(item.item) : [item]));

    it('is a Postman 2.1 collection with a folder per module and a request per operation', () => {
        expect(collection.info.schema).toBe('https://schema.getpostman.com/json/collection/v2.1.0/collection.json');
        expect(collection.info.name).toBe('Shop API');
        expect(collection.info.description).toContain('do not edit it by hand');
        expect(collection.item.map((folder: any) => folder.name)).toEqual(['orders', 'api', 'me', 'Scenarios']);
        expect(collection.item[0].description).toBe('Orders');
        expect(collection.item[1].description).toBe('');
        const urls = (folder: any) => flat(folder.item).map((request: any) => `${request.request.method} ${request.request.url.raw.split('?')[0]}`);
        expect(urls(collection.item[0])).toEqual(['GET {{host}}/orders/{{order_id}}', 'GET {{host}}/orders', 'POST {{host}}/orders/{{order_id}}/receipt']);
        expect(urls(collection.item[1])).toEqual([
            'POST {{host}}/orders', 'DELETE {{host}}/users/{{user_id}}/sessions/{{session_id}}', 'HEAD {{host}}/status', 'OPTIONS {{host}}/status',
        ]);
        expect(urls(collection.item[2])).toEqual(['PUT {{host}}/me']);
    });

    it('sends the token and the key the operation asks for, and the headers its parameters name', () => {
        const [one, list] = flat(collection.item[0].item);
        const create = flat(collection.item[1].item)[0];
        expect(one.request.header.map((header: any) => `${header.key}: ${header.value}`)).toEqual([
            'Authorization: Bearer {{auth_jwt}}', 'x-api-key: {{secret_api_key}}', 'x-extra: 1',
        ]);
        expect(list.request.header).toEqual([]);
        expect(create.request.header.map((header: any) => `${header.key}: ${header.value}`)).toEqual([
            'Authorization: Bearer {{auth_jwt}}', 'Idempotency-Key: {{my_key}}', 'X-Plain: {{x_plain}}',
        ]);
    });

    it('puts the required query parameters in the address and leaves the others off', () => {
        const list = flat(collection.item[0].item)[1];
        expect(list.request.url.raw).toBe('{{host}}/orders?id={{order_id}}&status={{status}}');
        expect(list.request.url.query).toEqual([
            { key: 'page', value: '', disabled: true }, { key: 'id', value: '{{order_id}}' }, { key: 'status', value: '{{status}}' },
        ]);
        expect(list.request.description).toBe('The list');
    });

    it('writes the body from the schema, or from the form fields, and applies the scenario of the operation', () => {
        const [one, , receipt] = flat(collection.item[0].item);
        const create = flat(collection.item[1].item)[0];
        expect(create.request.body.raw).toBe('raw text');
        expect(receipt.request.body.formdata).toEqual([{ key: 'file', type: 'file', value: '' }, { key: 'note', type: 'text', value: '<note>' }]);
        // A scenario on an operation: its name, description, body and scripts
        expect(one.name).toBe('Read it');
        expect(one.request.description).toBe('Mine');
        expect(JSON.parse(one.request.body.raw)).toEqual({ a: 1 });
        expect(one.event.map((event: any) => event.listen)).toEqual(['prerequest', 'test']);
        expect(one.event[1].script.exec).toEqual(['pm.test("x")']);
        // The body of a JSON route comes from its example, with nested objects, arrays and formats
        const me = flat(collection.item[2].item)[0];
        expect(JSON.parse(me.request.body.raw)).toEqual({ when: '2026-01-01T00:00:00.000Z', day: '2026-01-01', on: false, n: 0, any: null, deep: { a: [0] } });
        // A request with nothing special has no scripts and no body
        expect(flat(collection.item[1].item)[2].request).not.toHaveProperty('body');
        expect(receipt).not.toHaveProperty('event');
    });

    it('adds the scenario folders, with their requests, headers, scripts and nested folders', () => {
        const scenarios = collection.item[3];
        expect(scenarios.name).toBe('Scenarios');
        const [run] = scenarios.item;
        expect(run.name).toBe('Run it');
        expect(run.description).toBe('Many times');
        const [pay] = run.item;
        expect(pay.request.url.raw).toBe('{{host}}/orders/{{order_id}}/pay?dry=true');
        expect(pay.request.header.map((header: any) => header.key)).toEqual(['Authorization', 'x-api-key', 'Idempotency-Key']);
        expect(pay.event[0].script.exec).toEqual(['pm.test("y")']);
        expect(run.item[1].name).toBe('Inner');
        expect(run.item[1].item[0].request.body).toBeUndefined();
        expect(run.item[1].item[0]).not.toHaveProperty('description');
    });

    it('declares every variable the requests use, and an environment with the address and the keys', () => {
        const variables = collection.variable.map((variable: any) => variable.key);
        expect(variables).toEqual([...variables].sort());
        expect(variables).toEqual(expect.arrayContaining(['host', 'secret_api_key', 'auth_jwt', 'refresh_token', 'order_id', 'session_id', 'my_key', 'status', 'x_plain']));
        expect(collection.variable.find((variable: any) => variable.key === 'host').value).toBe('http://own.test');
        expect(environment.name).toBe('Shop API (local)');
        expect(environment.values.map((value: any) => value.key)).toEqual(['host', 'secret_api_key', 'super_admin_email', 'super_admin_password']);
        expect(environment.values[0].value).toBe('http://shop.test');
        expect(environment.values.map((value: any) => value.type)).toEqual(['default', 'secret', 'default', 'secret']);
        expect(JSON.stringify(environment)).not.toMatch(/eyJ|Bearer [A-Za-z0-9]/);
    });

    it('works without scenarios, tags, servers or info', () => {
        const bare = postmanFromOpenApi({ paths: { '/a': { get: { responses: {} } } } });
        expect(bare.collection.info.name).toBe('API');
        expect(bare.collection.item).toHaveLength(1);
        expect(bare.collection.item[0].name).toBe('api');
        expect(bare.collection.item[0].item[0].name).toBe('GET /a');
        expect(bare.environment.values[0].value).toBe('http://localhost:3000');
        expect(postmanFromOpenApi({}).collection.item).toEqual([]);
        // The root path
        expect(postmanFromOpenApi({ paths: { '/': { get: { responses: {} } } } }).collection.item[0].item[0].request.url.raw).toBe('{{host}}/');
    });
});

describe('the TypeScript client generator', () => {
    const source = clientFromOpenApi(document);

    it('writes an interface per schema (the input ones with optional fields) and a method per operation', () => {
        expect(source).toContain('export interface Order {\n    id: number;\n    title: string;\n    price: number | null;\n    "x-odd": unknown;\n    tags: Array<string>;\n}');
        expect(source).toContain('export interface OrderInput {\n    title?: string;\n    price?: number | null;\n    mix?: string | null;\n}');
        expect(source).toContain('export interface Plain {\n\n}');
        expect(source).toContain('getOrdersById(options: { params: { id: string } }): Promise<ApiEnvelope<Order>>');
        expect(source).toContain('getOrders(options: { query: { page?: number; id: string; status: string } }): Promise<ApiEnvelope<Array<Order>>>');
        expect(source).toContain('postOrders(options: { headers: { "Idempotency-Key": string; "X-Plain"?: string }; body: { title: string; price?: number | null; mix?: string | null } }): Promise<ApiEnvelope<Order>>');
        expect(source).toContain('postOrdersByIdReceipt(options: { params: { id: string }; body: FormData }): Promise<ApiEnvelope<Array<string | null>>>');
        expect(source).toContain('deleteUsersByIdSessionsBySessionId(options: { params: { id: string; sessionId: string } }): Promise<unknown>');
        expect(source).toContain('headStatus(): Promise<unknown>');
        expect(source).toContain('putMe(options?: { body?: {');
        expect(source).toContain('/** One order */');
    });

    it('turns every JSON Schema into a TypeScript type', () => {
        expect(tsType(document, undefined)).toBe('unknown');
        expect(tsType(document, {})).toBe('unknown');
        expect(tsType(document, { anyOf: [{ type: 'string' }, { type: 'integer' }] })).toBe('string | number');
        expect(tsType(document, { enum: ['a'] })).toBe('unknown');
        expect(tsType(document, { type: ['string', 'null'] })).toBe('string | null');
        expect(tsType(document, { type: 'boolean' })).toBe('boolean');
        expect(tsType(document, { type: 'null' })).toBe('null');
        expect(tsType(document, { type: 'object', additionalProperties: true })).toBe('Record<string, unknown>');
        expect(tsType(document, { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] })).toBe('{ a: string }');
        expect(tsType(document, { $ref: '#/components/schemas/Order' })).toBe('Order');
        expect(tsType(document, { allOf: [{ $ref: '#/components/schemas/OrderInput' }, { $ref: '#/components/schemas/Missing' }, { type: 'object', required: ['title'] }] }))
            .toBe('{ title: string; price?: number | null; mix?: string | null }');
        expect(tsType({}, { allOf: [{ $ref: '#/x/Missing' }] })).toBe('Record<string, unknown>');
    });

    it('compiles with the options of the project', () => {
        const file = path.join(ROOT, '.tmp-test', 'contract-generators-client.ts');
        const configFile = ts.readConfigFile(path.join(ROOT, 'tsconfig.json'), ts.sys.readFile);
        const options = ts.parseJsonConfigFileContent(configFile.config, ts.sys, ROOT).options;
        const host = ts.createCompilerHost({ ...options, noEmit: true });
        const read = host.readFile.bind(host);
        host.readFile = name => (path.resolve(name) === file ? source : read(name));
        host.fileExists = (name) => (path.resolve(name) === file ? true : ts.sys.fileExists(name));
        const program = ts.createProgram([file], { ...options, noEmit: true }, host);
        expect(ts.getPreEmitDiagnostics(program).filter(item => item.category === ts.DiagnosticCategory.Error)
            .map(item => ts.flattenDiagnosticMessageText(item.messageText, '\n'))).toEqual([]);
    });
});

describe('TenshiClient (the generated client of the application) with a fake fetch', () => {
    function fakeFetch(answers: Array<{ status?: number; body?: string }>) {
        const calls: Array<{ url: string; init: any }> = [];
        const send = async (url: string, init: any) => {
            calls.push({ url, init });
            const answer = answers.shift() ?? {};
            const status = answer.status ?? 200;
            return { ok: status >= 200 && status < 300, status, text: async () => answer.body ?? '' } as any;
        };
        return { calls, send: send as unknown as typeof fetch };
    }

    it('sends the address, path parameters, query, token, key and JSON body, and returns the answer', async () => {
        const { calls, send } = fakeFetch([{ body: JSON.stringify({ status: { id: 1 }, data: { id: 7 } }) }]);
        const client = new TenshiClient({ baseUrl: 'http://api.test///', apiKey: 'key-1', getToken: async () => 'tok-1', fetch: send });
        const answer: any = await client.putUdcEdit({ query: { id: 7 }, body: { name: 'x' } });
        expect(answer.data.id).toBe(7);
        expect(calls[0].url).toBe('http://api.test/udc/edit?id=7');
        expect(calls[0].init).toMatchObject({ method: 'PUT', body: '{"name":"x"}' });
        expect(calls[0].init.headers).toEqual({ 'x-api-key': 'key-1', Authorization: 'Bearer tok-1', 'Content-Type': 'application/json' });
    });

    it('writes the path parameters (encoded) and skips the query values that are not there', async () => {
        const { calls, send } = fakeFetch([{ body: '{}' }, { body: '{}' }]);
        const client = new TenshiClient({ baseUrl: 'http://api.test', fetch: send });
        await client.getPaymentsById({ params: { id: 'a b/c' } });
        expect(calls[0].url).toBe('http://api.test/payments/a%20b%2Fc');
        expect(calls[0].init.headers).toEqual({});
        expect(calls[0].init.body).toBeUndefined();
        await client.getUdcGetAll({ query: { page: 2, size: undefined, type: 'CATEGORY' } });
        expect(calls[1].url).toBe('http://api.test/udc/get_all?page=2&type=CATEGORY');
        await client.getUdcGetAll();
    });

    it('sends a form as it is, and numbers in headers as text', async () => {
        const { calls, send } = fakeFetch([{ body: '{}' }, { body: '{}' }]);
        const client = new TenshiClient({ baseUrl: 'http://api.test', getToken: () => null, fetch: send });
        const form = new FormData();
        form.append('note', 'hi');
        await client.postMePaymentsByIdProof({ params: { id: 3 as unknown as string }, body: form });
        expect(calls[0].init.body).toBe(form);
        expect(calls[0].init.headers).toEqual({});
        const part = new Uint8Array([1, 2]);
        await client.patchUploadsFilesById({ params: { id: 'u' }, headers: { 'Tus-Resumable': '1.0.0', 'Upload-Offset': 5 }, body: part });
        expect(calls[1].init.headers).toEqual({ 'Tus-Resumable': '1.0.0', 'Upload-Offset': '5', 'Content-Type': 'application/offset+octet-stream' });
        expect(calls[1].init.body).toBe(part);
    });

    it('answers the text of a body that is not JSON, and null for an empty one', async () => {
        const { send } = fakeFetch([{ body: '<html>' }, { body: '' }]);
        const client = new TenshiClient({ baseUrl: 'http://api.test', fetch: send });
        expect(await client.getDocs()).toBe('<html>');
        expect(await client.getDocs()).toBeNull();
    });

    it('throws TenshiApiError with the status and the body when the answer is not 2xx', async () => {
        const { send } = fakeFetch([{ status: 403, body: JSON.stringify({ status: { id: 9 }, data: null, info: 'No' }) }]);
        const client = new TenshiClient({ baseUrl: 'http://api.test', fetch: send });
        const failure = await client.getUdcGetAll().catch(error => error);
        expect(failure).toBeInstanceOf(TenshiApiError);
        expect(failure.httpStatus).toBe(403);
        expect(failure.body).toEqual({ status: { id: 9 }, data: null, info: 'No' });
        expect(failure.message).toBe('The API answered 403');
    });

    it('uses the global fetch when none is given', async () => {
        const original = globalThis.fetch;
        const calls: string[] = [];
        globalThis.fetch = (async (url: string) => { calls.push(url); return { ok: true, status: 200, text: async () => '{}' } as any; }) as any;
        try {
            await new TenshiClient({ baseUrl: 'http://global.test' }).getUdcGetAll();
        } finally {
            globalThis.fetch = original;
        }
        expect(calls).toEqual(['http://global.test/udc/get_all']);
    });
});
