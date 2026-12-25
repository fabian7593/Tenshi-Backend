import { Request, Response } from 'express';
import { Validator } from '@seriousme/openapi-schema-validator';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import GenericRoutes from '@TenshiJS/generics/Route/GenericRoutes';
import GenericController from '@TenshiJS/generics/Controller/GenericController';
import RequestHandlerBuilder from '@TenshiJS/generics/RequestHandler/RequestHandlerBuilder';
import IAdapterFromBody from '@TenshiJS/generics/Adapter/IAdapterFromBody';
import { defineModule } from '@TenshiJS/modules/defineModule';
import { ModuleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { getUrlParam } from '@TenshiJS/utils/generalUtils';
import { buildOpenApiDocument, openApiPath, operationIdOf } from '@TenshiJS/openapi/OpenApiBuilder';
import { fieldsOf, typeSchema } from '@TenshiJS/openapi/EntitySchema';
import { RouteRegistry, IDEMPOTENCY_KEY_HEADERS } from '@TenshiJS/openapi/RouteRegistry';
import { documentRoute, pathParamsOf } from '@TenshiJS/openapi/RouteCollector';
import { normalizeOpenApiConfig } from '@TenshiJS/config/ConfigManager';
import { TestItem } from '../support/entities/TestItem';
import OrganizationBrandingRoutes from '@TenshiJS/builtin/organization/routers/OrganizationBrandingRoutes';
import { Column, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';

/*
    The OpenAPI 3.1 document (tenshi/openapi/OpenApiBuilder.ts) of a few made-up routes that use every
    way a Tenshi route declares itself: the generic CRUD with a DTO, a custom action with
    requirePermission, a route with only describe(), and a plain handler.
*/

const config = ConfigManager.getInstance().getConfig();
const GENERIC = {} as unknown as GenericController;

class ItemDTO implements IAdapterFromBody {
    constructor(private readonly req: Request) {}

    private build(source: any): TestItem {
        const entity = new TestItem();
        entity.code = source.code;
        entity.name = source.name;
        entity.tenant = source.tenant;
        return entity;
    }

    entityFromPostBody() { return this.build(this.req.body); }
    entityFromPutBody() { return this.build(this.req.body); }
    entityToResponse(entity: TestItem) { return { id: entity.id, code: entity.code, name: entity.name, mystery: (entity as any).mystery }; }
    entitiesToResponse(entities: TestItem[] | null) { return (entities ?? []).map(entity => this.entityToResponse(entity)); }
}

/** A DTO that cannot be asked (it fails): the route is documented without its fields. */
class BrokenDTO extends ItemDTO {
    entityFromPostBody(): any { throw new Error('broken'); }
    entityToResponse(): any { throw new Error('broken'); }
}

/** A DTO that answers a list and builds a plain object. */
class PlainDTO extends ItemDTO {
    entityFromPostBody(): any { return { plain: true }; }
    entityFromPutBody(): any { return new TestItem(); }
    entityToResponse(): any { return [1, 2]; }
}

class ItemRoutes extends GenericRoutes {
    constructor() {
        super(GENERIC, '/items');
    }

    private builder(req: Request, res: Response, method: string) {
        return new RequestHandlerBuilder(res, req).setAdapter(new ItemDTO(req)).setMethod(method).isValidateRole('ITEM');
    }

    protected initializeRoutes() {
        const controller = () => this.getController() as any;
        this.router.get('/items/get', (req: Request, res: Response) => { this.getController().getById(this.builder(req, res, 'getItem').isLogicalDelete().build()); });
        this.router.get('/items/get_all', (req: Request, res: Response) => {
            const type = getUrlParam('type', req) || null;
            this.getController().getAll(this.builder(req, res, 'getItems').setFilters(type ? { where: { type } } : {}).build());
        });
        this.router.post('/items/add', (req: Request, res: Response) => {
            this.getController().insert(this.builder(req, res, 'insertItem').setRequiredFiles([req.body.code, req.body.name]).build());
        });
        this.router.put('/items/edit', (req: Request, res: Response) => { this.getController().update(this.builder(req, res, 'updateItem').build()); });
        this.router.delete('/items/delete', (req: Request, res: Response) => { this.getController().delete(this.builder(req, res, 'deleteItem').build()); });
        this.router.post('/items/add_multiple', (req: Request, res: Response) => { this.getController().insertMultiple(this.builder(req, res, 'insertMany').build()); });
        this.router.patch('/items/edit_multiple', (req: Request, res: Response) => { this.getController().updateMultiple(this.builder(req, res, 'updateMany').build()); });
        this.router.patch('/items/edit_multiple_by_ids', (req: Request, res: Response) => {
            this.getController().updateMultipleByIds(this.builder(req, res, 'updateByIds').setRequiredFiles([req.body.ids]).build());
        });
        this.router.post('/items/delete_multiple', (req: Request, res: Response) => { this.getController().deleteMultiple(this.builder(req, res, 'deleteMany').build()); });

        // A custom action: its own permission and credits, no DTO
        this.router.post('/items/:id/report', this.requirePermission('item.report'), (req: Request, res: Response) =>
            controller().report(new RequestHandlerBuilder(res, req).setMethod('report').requirePermission('item.report').requireCredits(2).transactional()
                .setRequiredFiles([req.body.from, req.body.to]).build()));
        this.describe('post', '/items/:id/report', {
            summary: 'A report', description: 'Needs two credits.', query: { format: { type: 'string', enum: ['csv', 'pdf'] } },
            headers: { ...IDEMPOTENCY_KEY_HEADERS, 'X-Optional': { required: false, schema: { type: 'integer' }, description: 'Optional' } },
            response: { type: 'object', properties: { url: { type: 'string' } } }, example: { from: '2026-01-01', to: '2026-02-01' },
        });

        // Only describe(): the handler does not build a RequestHandler
        this.router.post('/items/plain', (_req: Request, _res: Response) => undefined);
        this.describe('post', '/items/plain', { summary: 'Plain', body: { type: 'object', properties: { a: { type: 'string' } } } });
        this.router.post('/items/upload', (req: Request, res: Response) => { this.getController().insert(this.builder(req, res, 'uploadItem').build()); });
        this.describe('post', '/items/upload', { summary: 'Upload', contentType: 'multipart/form-data' });
        this.describe('post', '/items/add', { example: { code: 'c1', name: 'n1' } });

        // A route without a DTO that names the fields it requires
        this.router.post('/items/tag', (req: Request, res: Response) => {
            controller().tag(new RequestHandlerBuilder(res, req).setMethod('tag').setRequiredFiles([req.body.label])
                .setRegexValidation([['LANGUAGE_MAX_LENGHT_REGEX', req.body.language as string]]).build());
        });
        this.router.get('/items/public', (_req: Request, _res: Response) => undefined);
        this.router.get('/items/:id', (req: Request, res: Response) => { controller().one(new RequestHandlerBuilder(res, req).setMethod('one').build()); });
        // Its own list (no generic getAll) inside an item, and an action on the id of the path through the generic update
        this.router.get('/items/:id/parts', (req: Request, res: Response) => { controller().parts(new RequestHandlerBuilder(res, req).setMethod('parts').build()); });
        this.describe('get', '/items/:id/parts', {
            summary: 'Parts', path: { id: { type: 'string', format: 'uuid', description: 'The item' } }, query: { id: { type: 'string' }, color: { type: 'string' } }, paged: true,
        });
        this.router.put('/items/:id/resume', (req: Request, res: Response) => { this.getController().update(this.builder(req, res, 'resumeItem').build()); });
        this.describe('put', '/items/:id/resume', { noBody: true, summary: 'Resume', errors: [402, 409] });
        // The same words as /items/:id/report... two routes that give the same operation id
        this.router.post('/items-report', (_req: Request, _res: Response) => undefined);
        this.router.post('/items/report', (_req: Request, _res: Response) => undefined);
    }
}

class OddRoutes extends GenericRoutes {
    constructor() {
        super(GENERIC, '/odd');
    }

    protected initializeRoutes() {
        this.router.post('/odd/broken', (req: Request, res: Response) => {
            new RequestHandlerBuilder(res, req).setAdapter(new BrokenDTO(req)).setMethod('x').build();
        });
        this.router.post('/odd/plain', (req: Request, res: Response) => {
            this.getController().insert(new RequestHandlerBuilder(res, req).setAdapter(new PlainDTO(req)).setMethod('x').build());
        });
        this.router.put('/odd/plain', (req: Request, res: Response) => {
            this.getController().update(new RequestHandlerBuilder(res, req).setAdapter(new PlainDTO(req)).setMethod('x').build());
        });
        this.router.get('/odd/read', (req: Request, res: Response) => {
            this.getController().getAll(new RequestHandlerBuilder(res, req).setAdapter(new PlainDTO(req)).setMethod('x').build());
        });
        // A DTO whose entity has an unknown column: its schema is {}
        this.router.get('/odd/get', (req: Request, res: Response) => {
            this.getController().getById(new RequestHandlerBuilder(res, req).setAdapter(new ItemDTO(req)).setMethod('x').build());
        });
    }
}

class HealthLikeRoutes extends GenericRoutes {
    constructor() {
        super(GENERIC, '/open');
    }

    protected initializeRoutes() {
        this.router.get('/open/ping', (_req: Request, _res: Response) => undefined);
    }
}

function registries() {
    const registry = new RouteRegistry();
    registry.claim('items', [new ItemRoutes()]);
    registry.claim('odd', [new OddRoutes()]);
    registry.claim('open', [new HealthLikeRoutes()]);
    const modules = new ModuleRegistry();
    modules.register(
        defineModule({ name: 'items', version: '1.0.0', description: 'The items of the tests' }),
        defineModule({ name: 'open', version: '1.0.0', description: 'Before the security', mountsBeforeSecurity: true }),
    );
    return { registry, modules };
}

/** The real configuration with the public routes and the key that [overrides] say. */
function configWith(overrides: { validateKey?: boolean; title?: string; description?: string }) {
    return {
        ...config,
        SERVER: { ...config.SERVER, VALIDATE_API_KEY: overrides.validateKey ?? true },
        HTTP_REQUEST: { ...config.HTTP_REQUEST, REQUEST_WITHOUT_JWT: ['/items/public'], REQUEST_WITHOUT_API_KEY: ['/items/public'] },
        OPENAPI: { ...config.OPENAPI, TITLE: overrides.title ?? '', DESCRIPTION: overrides.description ?? '' },
    };
}

describe('openApiPath and operationIdOf', () => {
    it('writes the parameters between braces and the words as camelCase', () => {
        expect(openApiPath('/payments/:id/proofs/:proofId')).toBe('/payments/{id}/proofs/{proofId}');
        expect(operationIdOf('get', '/payments/:id/proofs/:proofId/file')).toBe('getPaymentsByIdProofsByProofIdFile');
        expect(operationIdOf('post', '/auth/2fa/enroll/confirm')).toBe('postAuth2faEnrollConfirm');
        expect(pathParamsOf('/a/:x/b/:y_z')).toEqual(['x', 'y_z']);
    });
});

describe('the OpenAPI document of made-up routes', () => {
    let doc: any;

    beforeAll(async () => {
        const { registry, modules } = registries();
        doc = await buildOpenApiDocument({ registry, modulesRegistry: modules, config: configWith({ title: 'Items API', description: 'About items' }) });
    });

    it('is OpenAPI 3.1 and validates against the official schema', async () => {
        expect(doc.openapi).toBe('3.1.0');
        const result = await new Validator().validate(doc);
        expect(result.errors ?? null).toBeNull();
        expect(result.valid).toBe(true);
    });

    it('has the info, the server and a tag per module with the description of its defineModule', () => {
        expect(doc.info).toEqual({ title: 'Items API', version: config.OPENAPI.VERSION, description: 'About items' });
        expect(doc.servers).toEqual([{ url: String(config.COMPANY.BACKEND_HOST).replace(/\/+$/, '') }]);
        expect(doc.tags).toEqual([
            { name: 'items', description: 'The items of the tests' },
            { name: 'odd', description: '' },
            { name: 'open', description: 'Before the security' },
        ]);
    });

    it('uses the company name as the title when OPENAPI.TITLE is empty, and has no description', async () => {
        const { registry, modules } = registries();
        const plain = await buildOpenApiDocument({ registry, modulesRegistry: modules, config: configWith({}) });
        expect(plain.info.title).toBe(`${config.COMPANY.NAME} API`);
        expect(plain.info).not.toHaveProperty('description');
    });

    it('documents the generic CRUD from the DTO: permission, query, body, answer', () => {
        const get = doc.paths['/items/get'].get;
        expect(get['x-permission']).toBe('item.get_by_id');
        expect(get['x-role-module']).toBe('ITEM');
        expect(get.parameters).toEqual([{ name: 'id', in: 'query', required: true, schema: { type: ['string', 'integer'] } }]);
        expect(get.security).toEqual([{ bearerAuth: [], apiKeyAuth: [] }]);
        expect(get.responses['200'].content['application/json'].schema.properties.data).toEqual({ $ref: '#/components/schemas/TestItem' });
        expect(Object.keys(get.responses)).toEqual(['200', '400', '401', '403', '404', '429', '500']);

        const list = doc.paths['/items/get_all'].get;
        expect(list['x-permission']).toBe('item.get_all');
        expect(list.parameters.map((parameter: any) => parameter.name)).toEqual(['page', 'size', 'type']);
        expect(list.responses['200'].content['application/json'].schema.properties.data).toEqual({ type: 'array', items: { $ref: '#/components/schemas/TestItem' } });
        expect(list.responses['200'].content['application/json'].schema.properties.pagination).toEqual({ $ref: '#/components/schemas/Pagination' });

        const add = doc.paths['/items/add'].post;
        expect(add['x-permission']).toBe('item.create');
        const body = add.requestBody.content['application/json'];
        expect(body.example).toEqual({ code: 'c1', name: 'n1' });
        expect(body.schema).toEqual({ allOf: [{ $ref: '#/components/schemas/TestItemInput' }, { type: 'object', required: ['code', 'name'] }] });
        expect(add.requestBody.required).toBe(true);
        expect(doc.paths['/items/edit'].put['x-permission']).toBe('item.update');
        expect(doc.paths['/items/delete'].delete['x-permission']).toBe('item.delete');
    });

    it('says whose the rows are, from what the modules declare', async () => {
        const rowsWith = async (owner: object) => {
            const { registry } = registries();
            const owners = new ModuleRegistry();
            owners.register(defineModule({ name: 'owners', version: '1.0.0', description: 'Whose the rows are', ...owner } as any));
            const built: any = await buildOpenApiDocument({ registry, modulesRegistry: owners, config: configWith({}) });
            return built.components.schemas.TestItem['x-rows'];
        };
        expect(doc.components.schemas.TestItem).not.toHaveProperty('x-rows');
        expect(await rowsWith({ tenantEntities: [TestItem] })).toBe('organization');
        expect(await rowsWith({ personalEntities: [TestItem] })).toBe('person');
        expect(await rowsWith({ tenantEntities: [TestItem], personalEntities: [TestItem] })).toBe('organization_person');
    });

    it('names the resource for people: the schema, its plural and the summary of the generic routes', () => {
        expect(doc.components.schemas.TestItem).toEqual(expect.objectContaining({ title: 'Test item', 'x-title-plural': 'Test items' }));
        expect(doc.paths['/items/get_all'].get.summary).toBe('List the test items');
        expect(doc.paths['/items/get'].get.summary).toBe('Get one test item by its id');
        expect(doc.paths['/items/add'].post.summary).toBe('Create a new test item');
        expect(doc.paths['/items/edit_multiple_by_ids'].patch.summary).toBe('Edit several test items with the same changes');
        // What the route says wins, and a route without a resource keeps its method and path
        expect(doc.paths['/items/upload'].post.summary).toBe('Upload');
        expect(doc.paths['/items/tag'].post.summary).toBe('POST /items/tag');
    });

    it('types the entity schemas from the columns: required, nullable, lengths, only the fields the DTO reads or answers', () => {
        const entity = doc.components.schemas.TestItem;
        expect(entity.properties.code).toEqual({ type: 'string', maxLength: 100 });
        expect(entity.properties.id).toEqual({ type: 'integer' });
        // A field of the answer that is no column: any value
        expect(entity.properties.mystery).toEqual({});
        expect(Object.keys(entity.properties)).toEqual(['id', 'code', 'name', 'mystery']);
        const input = doc.components.schemas.TestItemInput;
        expect(Object.keys(input.properties)).toEqual(['code', 'name', 'tenant']);
        expect(input.properties.tenant).toEqual({ type: ['string', 'null'], maxLength: 50 });
        expect(input).not.toHaveProperty('required');
    });

    it('knows the shape of the bulk bodies from the controller method the route calls', () => {
        const input = { $ref: '#/components/schemas/TestItemInput' };
        expect(doc.paths['/items/add_multiple'].post.requestBody.content['application/json'].schema).toEqual({ type: 'array', items: input });
        expect(doc.paths['/items/edit_multiple'].patch.requestBody.content['application/json'].schema).toEqual({ type: 'array', items: input });
        expect(doc.paths['/items/edit_multiple_by_ids'].patch.requestBody.content['application/json'].schema).toEqual({
            allOf: [input, { type: 'object', required: ['ids'], properties: { ids: { type: 'array', items: { type: ['string', 'integer'] } } } }],
        });
        expect(doc.paths['/items/delete_multiple'].post.requestBody.content['application/json'].schema).toEqual({
            type: 'object', required: ['ids'], properties: { ids: { type: 'array', items: { type: ['string', 'integer'] } } },
        });
        // "ids" is not a field of the entity
        expect(doc.components.schemas.TestItemInput.properties).not.toHaveProperty('ids');
    });

    it('documents a custom action: its permission, credits, transaction, describe() and the path parameter', () => {
        const report = doc.paths['/items/{id}/report'].post;
        expect(report.summary).toBe('A report');
        expect(report.description).toBe('Needs two credits.');
        expect(report['x-permission']).toBe('item.report');
        expect(report['x-ai-credits']).toBe(2);
        expect(report['x-transactional']).toBe(true);
        expect(report).not.toHaveProperty('x-role-module');
        expect(report.parameters).toEqual([
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'format', in: 'query', required: false, schema: { type: 'string', enum: ['csv', 'pdf'] } },
            { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' }, description: IDEMPOTENCY_KEY_HEADERS['Idempotency-Key'].description, example: '{{idempotency_key}}' },
            { name: 'X-Optional', in: 'header', required: false, schema: { type: 'integer' }, description: 'Optional' },
        ]);
        expect(report.requestBody.content['application/json'].example).toEqual({ from: '2026-01-01', to: '2026-02-01' });
        expect(report.responses['200'].content['application/json'].schema.properties.data).toEqual({ type: 'object', properties: { url: { type: 'string' } } });
        expect(Object.keys(report.responses)).toEqual(['200', '400', '401', '402', '403', '404', '429', '500']);
    });

    it('a list of its own says paged: page and size join its query, and the answer has the pagination', () => {
        const parts = doc.paths['/items/{id}/parts'].get;
        expect(parts.parameters.map((parameter: any) => `${parameter.in}:${parameter.name}`)).toEqual(['path:id', 'query:color', 'query:page', 'query:size']);
        expect(parts.parameters[0].schema).toEqual({ type: 'string', format: 'uuid', description: 'The item' });
        expect(parts.parameters[3].schema).toEqual({ type: 'integer', minimum: 1, maximum: config.SERVER.MAX_PAGE_SIZE, default: config.HTTP_REQUEST.PAGE_SIZE });
        expect(parts.responses['200'].content['application/json'].schema.properties.pagination).toEqual({ $ref: '#/components/schemas/Pagination' });
    });

    it('an id in the path is never asked for again in the query, and a route names the errors the builder cannot know', () => {
        const resume = doc.paths['/items/{id}/resume'].put;
        expect(resume.parameters).toEqual([{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }]);
        expect(resume).not.toHaveProperty('requestBody');
        expect(Object.keys(resume.responses)).toEqual(['200', '400', '401', '402', '403', '404', '409', '429', '500']);
    });

    it('documents what describe() gives when the handler builds nothing, and a form with a file', () => {
        const plain = doc.paths['/items/plain'].post;
        expect(plain.summary).toBe('Plain');
        expect(plain.requestBody.content['application/json'].schema).toEqual({ type: 'object', properties: { a: { type: 'string' } } });
        expect(plain).not.toHaveProperty('x-permission');

        const upload = doc.paths['/items/upload'].post.requestBody.content['multipart/form-data'];
        expect(upload.schema.allOf[1]).toEqual({ type: 'object', properties: { file: { type: 'string', format: 'binary' } } });
    });

    it('documents the fields a route requires even when it has no DTO, and a route with nothing declared', () => {
        expect(doc.paths['/items/tag'].post.requestBody.content['application/json'].schema).toEqual({
            // A field with a rule of regex.json is in the body, required or not
            type: 'object', properties: { label: {}, language: { type: 'string', pattern: expect.any(String) } }, required: ['label'],
        });
        const open = doc.paths['/items/{id}'].get;
        expect(open).not.toHaveProperty('requestBody');
        expect(open.summary).toBe('GET /items/{id}');
        expect(doc.paths['/items-report'].post.requestBody.required).toBe(false);
    });

    it('gives every operation its own id', () => {
        const ids: string[] = [];
        for (const operations of Object.values<any>(doc.paths)) {
            for (const operation of Object.values<any>(operations)) ids.push(operation.operationId);
        }
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids).toEqual(expect.arrayContaining(['postItemsReport', 'postItemsReport2']));
    });

    it('takes the security of each route from the public lists of the configuration, and from the module', () => {
        expect(doc.paths['/items/public'].get.security).toEqual([]);
        expect(doc.paths['/open/ping'].get.security).toEqual([]);
        expect(doc.paths['/items/plain'].post.security).toEqual([{ bearerAuth: [], apiKeyAuth: [] }]);
        expect(doc.components.securitySchemes.bearerAuth.scheme).toBe('bearer');
        expect(doc.components.securitySchemes.apiKeyAuth.name).toBe('x-api-key');
    });

    it('answers with the statuses of statusResponse.json', () => {
        expect(Object.keys(doc.components.responses)).toEqual(['Error400', 'Error401', 'Error402', 'Error403', 'Error404', 'Error409', 'Error422', 'Error429', 'Error500', 'Error502', 'Error503']);
        expect(doc.components.responses.Error400.description).toContain('Validations Error');
        expect(doc.components.responses.Error429.description).toBe('Too Many Requests');
    });

    it('documents the odd DTOs without failing: a DTO that throws, an object that is no entity, an answer that is a list', () => {
        const broken = doc.paths['/odd/broken'].post;
        expect(broken.requestBody.content['application/json'].schema).toEqual({ type: 'object', additionalProperties: true });
        const plain = doc.paths['/odd/plain'];
        expect(plain.post.requestBody.content['application/json'].schema).toEqual({ type: 'object', additionalProperties: true });
        expect(plain.put.requestBody).toBeDefined();
        expect(doc.paths['/odd/read'].get.responses['200'].content['application/json'].schema.properties.data).toEqual({});
    });
});

describe('the API key only where SERVER.VALIDATE_API_KEY asks for it', () => {
    it('leaves it out of the security when it is off', async () => {
        const { registry, modules } = registries();
        const doc = await buildOpenApiDocument({ registry, modulesRegistry: modules, config: configWith({ validateKey: false }) });
        expect(doc.paths['/items/plain'].post.security).toEqual([{ bearerAuth: [] }]);
    });
});

describe('documentRoute', () => {
    it('says a route was not probed when its handler does something else first', async () => {
        const documented = await documentRoute({ module: 'm', method: 'get', path: '/x/:id', handlers: [() => { throw new Error('first'); }], routerName: '', description: null });
        expect(documented).toMatchObject({ probed: false, pathParams: ['id'], permission: null, roleModule: null, action: null, entity: null, credits: null, transactional: false });
        const without = await documentRoute({ module: 'm', method: 'get', path: '/x', handlers: [], routerName: '', description: null });
        expect(without.probed).toBe(false);
    });
});

describe('a route of the company of the token', () => {
    it('PUT /organization/branding asks for no id: the company is always the one of the token', async () => {
        const registry = new RouteRegistry();
        registry.claim('organization', [new OrganizationBrandingRoutes()]);
        const doc: any = await buildOpenApiDocument({ registry, modulesRegistry: new ModuleRegistry(), config: configWith({}) });
        const update = doc.paths['/organization/branding'].put;
        expect((update.parameters ?? []).filter((parameter: any) => parameter.in !== 'header')).toEqual([]);
        expect(update.requestBody.content['application/json'].schema.properties).toHaveProperty('slug');
    });
});

describe('the columns of an entity', () => {
    class Base {
        @PrimaryGeneratedColumn({ type: 'int' }) id: number;
        @Column({ type: 'varchar', length: 20 }) title: string;
    }

    @Entity('openapi_test_children')
    class Child extends Base {
        @Column({ type: 'decimal', nullable: true }) price: number | null;
        @Column({ default: false }) active: boolean;
        @Column({ type: 'datetime' }) when: Date;
        @Column() free: string;
    }

    @Entity('openapi_test_grandchildren')
    class Grandchild {
        @PrimaryGeneratedColumn({ type: 'int' }) id: number;
        @Column({ type: 'int' }) child_id: number;
        @ManyToOne(() => Child) @JoinColumn({ name: 'child_id' }) child?: Child;
        @Column({ name: 'other_id', type: 'int', nullable: true }) other: number | null;
        @ManyToOne('Child') @JoinColumn({ name: 'other_id' }) otherChild?: Child;
        @Column({ type: 'int' }) plain: number;
    }

    it('reads the columns of the class and the classes it extends, with what each one needs', () => {
        const fields = fieldsOf(Child);
        expect([...fields.keys()]).toEqual(['id', 'title', 'price', 'active', 'when', 'free']);
        expect(fields.get('id')).toEqual({ schema: { type: 'integer' }, required: false });
        expect(fields.get('title')).toEqual({ schema: { type: 'string', maxLength: 20 }, required: true });
        expect(fields.get('price')).toEqual({ schema: { type: ['number', 'null'] }, required: false });
        expect(fields.get('active')).toEqual({ schema: { type: 'boolean' }, required: false });
        expect(fields.get('when')).toEqual({ schema: { type: 'string', format: 'date-time' }, required: true });
        // No column type: what TypeScript says about the property
        expect(fields.get('free')).toEqual({ schema: { type: 'string' }, required: true });
        expect(fieldsOf(class Nothing {}).size).toBe(0);
    });

    it('says which entity a foreign key points to, so a web shows its name and never asks for an id', () => {
        const fields = fieldsOf(Grandchild);
        expect(fields.get('child_id')!.schema).toEqual({ type: 'integer', 'x-relation': 'Child' });
        expect(fields.get('other')!.schema).toEqual({ type: ['integer', 'null'], 'x-relation': 'Child' });
        expect(fields.get('plain')!.schema).toEqual({ type: 'integer' });
    });

    it('maps every column type', () => {
        expect(typeSchema('bool', undefined, undefined)).toEqual({ type: 'boolean' });
        expect(typeSchema('tinyint', Boolean, 1)).toEqual({ type: 'boolean' });
        expect(typeSchema('tinyint', Number, undefined)).toEqual({ type: 'integer' });
        expect(typeSchema('bigint', undefined, undefined)).toEqual({ type: 'integer' });
        expect(typeSchema('double', undefined, undefined)).toEqual({ type: 'number' });
        expect(typeSchema(Number, undefined, undefined)).toEqual({ type: 'number' });
        expect(typeSchema('date', undefined, undefined)).toEqual({ type: 'string', format: 'date' });
        expect(typeSchema('timestamp', undefined, undefined)).toEqual({ type: 'string', format: 'date-time' });
        expect(typeSchema('text', undefined, undefined)).toEqual({ type: 'string', 'x-multiline': true });
        expect(typeSchema('varchar', undefined, 80)).toEqual({ type: 'string', maxLength: 80 });
        expect(typeSchema('enum', undefined, 0)).toEqual({ type: 'string' });
        expect(typeSchema('vector', undefined, 3)).toEqual({ type: 'array', items: { type: 'number' } });
        expect(typeSchema('json', undefined, undefined)).toEqual({});
        expect(typeSchema(undefined, Number, undefined)).toEqual({ type: 'number' });
        expect(typeSchema(undefined, Boolean, undefined)).toEqual({ type: 'boolean' });
        expect(typeSchema(undefined, Date, undefined)).toEqual({ type: 'string', format: 'date-time' });
        expect(typeSchema(undefined, Object, undefined)).toEqual({});
        expect(typeSchema('geometry', undefined, undefined)).toEqual({});
    });
});

describe('OPENAPI configuration', () => {
    it('fills every key: nothing is served in production, version 1.0.0', () => {
        expect(normalizeOpenApiConfig(undefined)).toEqual({ PRODUCTION: 'off', FILE: 'openapi.json', TITLE: '', VERSION: '1.0.0', DESCRIPTION: '' });
        expect(normalizeOpenApiConfig({ PRODUCTION: 'protected', FILE: 'docs/api.json', TITLE: ' My API ', VERSION: '2.1.0', DESCRIPTION: 'Text' }))
            .toEqual({ PRODUCTION: 'protected', FILE: 'docs/api.json', TITLE: 'My API', VERSION: '2.1.0', DESCRIPTION: 'Text' });
        expect(normalizeOpenApiConfig({ PRODUCTION: 'yes', TITLE: 5, VERSION: '  ' })).toEqual({ PRODUCTION: 'off', FILE: 'openapi.json', TITLE: '', VERSION: '1.0.0', DESCRIPTION: '' });
    });
});
