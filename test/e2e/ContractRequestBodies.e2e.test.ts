import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { fullOpenApiDocument } from '../../automation/Contract';
import { describeWithDb } from '../support/testEnv';

/*
    The request bodies of the contract (2.1m, point 6). A route that reads a body must say what it is: the fields, their types, which are
    required, the values and the limits, and an example. A POST, PUT or PATCH that reads no body says so (describe({ noBody: true })) and has no
    requestBody at all. The document is the one the app builds now with every module on (the same source as openapi.json; the test of the
    contract checks that the file is up to date).

    This test fails when a route with a body leaves it as "any object" (no properties, no reference), unless it is in GENERIC_ALLOWED with the
    reason. A new route that forgets to describe its body makes it fail: describe it in its router (body: ...) or, if it reads nothing, noBody: true.
*/

/** The bodies that are free on purpose, each with the reason. */
const GENERIC_ALLOWED: Record<string, string> = {
    'PUT /me/preferences': 'the keys are the preference definitions of the project (GET /me/preferences), so the body can only say "key -> value"',
    'POST /payments/webhooks/{provider}': 'the event of the payment provider: its shape is the provider\'s, checked by its signature, not ours',
};

const METHODS_WITH_BODY = ['post', 'put', 'patch'];

describeWithDb('e2e: the request bodies of the contract are described', () => {
    let document: any;
    const bodies: Array<{ key: string; media: string; schema: any; operation: any }> = [];

    beforeAll(async () => {
        await Database.getInstance();
        document = await fullOpenApiDocument();
        for (const [route, byMethod] of Object.entries<any>(document.paths)) {
            for (const [method, operation] of Object.entries<any>(byMethod)) {
                for (const [media, content] of Object.entries<any>(operation.requestBody?.content ?? {})) {
                    bodies.push({ key: `${method.toUpperCase()} ${route}`, media, schema: content.schema, operation });
                }
            }
        }
    });
    afterAll(async () => { await Database.closeConnection(); });

    /** An object that says nothing: no properties and no way to know them */
    const isGeneric = (schema: any): boolean => {
        if (schema === undefined || schema === null) return true;
        if (schema.$ref !== undefined || schema.oneOf !== undefined || schema.anyOf !== undefined || schema.allOf !== undefined) return false;
        if (schema.type === 'array') return schema.items === undefined || isGeneric(schema.items);
        if (schema.type === 'object' || (Array.isArray(schema.type) && schema.type.includes('object'))) {
            return schema.properties === undefined || Object.keys(schema.properties).length === 0;
        }
        return Object.keys(schema).length === 0;
    };

    it('walks a real document with many bodies (a broken walk would pass the rest)', () => {
        expect(bodies.length).toBeGreaterThan(100);
    });

    it('no route leaves its body as "any object", except the ones listed with their reason', () => {
        const generic = bodies.filter(body => isGeneric(body.schema) && GENERIC_ALLOWED[body.key] === undefined).map(body => `${body.key} (${body.media})`);
        expect(generic).toEqual([]);
    });

    it('the list of free bodies holds no stale entry (the route still has a free body) and every reason says something', () => {
        const free = new Set(bodies.filter(body => isGeneric(body.schema)).map(body => body.key));
        expect(Object.keys(GENERIC_ALLOWED).filter(key => !free.has(key))).toEqual([]);
        for (const reason of Object.values(GENERIC_ALLOWED)) expect(reason.length).toBeGreaterThan(20);
    });

    it('a route that reads no body has none: a POST, PUT or PATCH never carries an empty "any object" for nothing', () => {
        const withBody = new Set(bodies.map(body => body.key));
        // A POST/PUT/PATCH without requestBody is fine (noBody); what must not exist is a requestBody that is not an object, an array or bytes
        const odd = bodies.filter(body => !['object', 'array', 'string'].includes(Array.isArray(body.schema?.type) ? body.schema.type[0] : body.schema?.type)
            && body.schema?.$ref === undefined && body.schema?.allOf === undefined && body.schema?.oneOf === undefined && body.schema?.anyOf === undefined)
            .map(body => body.key);
        expect(odd).toEqual([]);
        expect(withBody.size).toBeGreaterThan(100);
    });

    it('the properties of every body say their type (or a reference, an enumeration or a choice)', () => {
        const untyped: string[] = [];
        const visit = (key: string, schema: any, where: string, depth: number) => {
            if (schema === null || typeof schema !== 'object' || depth > 6) return;
            for (const part of ['allOf', 'oneOf', 'anyOf']) for (const item of schema[part] ?? []) visit(key, item, where, depth + 1);
            for (const [name, property] of Object.entries<any>(schema.properties ?? {})) {
                const says = property.type !== undefined || property.$ref !== undefined || property.enum !== undefined || property.const !== undefined
                    || property.oneOf !== undefined || property.anyOf !== undefined || property.allOf !== undefined;
                if (!says) untyped.push(`${key} ${where}${name}`);
                visit(key, property, `${where}${name}.`, depth + 1);
            }
            if (schema.items !== undefined) visit(key, schema.items, `${where}[].`, depth + 1);
        };
        for (const body of bodies) visit(body.key, body.schema, '', 0);
        expect(untyped).toEqual([]);
    });

    it('nothing uses "nullable" (OpenAPI 3.1 says type: ["string", "null"])', () => {
        expect(JSON.stringify(document)).not.toContain('"nullable"');
    });

    it('every body has an example (Postman and the client send it), and the methods that carry one are the ones that write', () => {
        const noExample = bodies.filter(body => body.media === 'application/json' && body.operation.requestBody.content['application/json'].example === undefined).map(body => body.key);
        expect(noExample).toEqual([]);
        for (const body of bodies) expect(METHODS_WITH_BODY).toContain(body.key.split(' ')[0].toLowerCase());
    });
});
