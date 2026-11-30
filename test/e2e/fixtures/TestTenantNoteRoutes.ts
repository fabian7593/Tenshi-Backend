import { Request, Response } from 'express';
import GenericRoutes from '@TenshiJS/generics/Route/GenericRoutes';
import GenericController from '@TenshiJS/generics/Controller/GenericController';
import RequestHandlerBuilder from '@TenshiJS/generics/RequestHandler/RequestHandlerBuilder';
import IAdapterFromBody from '@TenshiJS/generics/Adapter/IAdapterFromBody';
import { defineModule } from '@TenshiJS/modules/defineModule';
import { TestTenantNote } from '../../support/entities/TestTenantNote';

/** Module name of the fixture in the permissions of the multi-tenant e2e tests. */
export const TEST_TENANT_NOTE_MODULE = 'TEST_TENANT_NOTE';

/** The test module that declares the tenant entity. */
export const testTenantModule = defineModule({
    name: 'test_tenant_notes',
    version: '1.0.0',
    description: 'The tenant entity of the multi-tenant e2e tests',
    tenantEntities: [TestTenantNote],
});

/** The body of the notes. On purpose it copies tenant_id from the body: the repository must ignore it. */
class TestTenantNoteDTO implements IAdapterFromBody {
    constructor(private readonly req: Request) {}

    private build(source: any): TestTenantNote {
        const entity = new TestTenantNote();
        source = source ?? {};
        entity.code = source.code;
        entity.title = source.title;
        entity.tenant_id = source.tenant_id;
        return entity;
    }

    entityFromPostBody() { return this.build(this.req.body); }
    entityFromPutBody() { return this.build(this.req.body); }
    entityFromObject(obj: any) { return this.build(obj); }
    entityToResponse(entity: TestTenantNote) {
        return { id: entity.id, code: entity.code, title: entity.title, tenant_id: entity.tenant_id, user_id: entity.user_id };
    }
    entitiesToResponse(entities: TestTenantNote[] | null) { return (entities ?? []).map(e => this.entityToResponse(e)); }
}

/** A generic CRUD on a tenant entity: every route keeps to the organization of the token. */
export class TestTenantNoteRoutes extends GenericRoutes {
    constructor() {
        super(new GenericController(TestTenantNote), '/test_tenant_note');
    }

    private builder(req: Request, res: Response, method: string) {
        return new RequestHandlerBuilder(res, req)
            .setAdapter(new TestTenantNoteDTO(req))
            .setMethod(method)
            .isValidateRole(TEST_TENANT_NOTE_MODULE)
            .isLogicalDelete();
    }

    protected initializeRoutes() {
        const name = this.getRouterName();
        this.router.get(`${name}/get`, (req: Request, res: Response) => this.getController().getById(this.builder(req, res, 'getNote').build()));
        this.router.get(`${name}/get_by_code`, (req: Request, res: Response) => this.getController().getByCode(this.builder(req, res, 'getNoteByCode').build()));
        this.router.get(`${name}/get_all`, (req: Request, res: Response) => this.getController().getAll(this.builder(req, res, 'getNotes').build()));
        this.router.post(`${name}/add`, (req: Request, res: Response) =>
            this.getController().insert(this.builder(req, res, 'insertNote').setRequiredFiles([req.body?.code, req.body?.title]).build()));
        this.router.put(`${name}/edit`, (req: Request, res: Response) => this.getController().update(this.builder(req, res, 'updateNote').build()));
        this.router.delete(`${name}/delete`, (req: Request, res: Response) => this.getController().delete(this.builder(req, res, 'deleteNote').build()));
        this.router.patch(`${name}/edit_multiple_by_ids`, (req: Request, res: Response) =>
            this.getController().updateMultipleByIds(this.builder(req, res, 'updateNotes').build()));
        this.router.post(`${name}/delete_multiple`, (req: Request, res: Response) =>
            this.getController().deleteMultiple(this.builder(req, res, 'deleteNotes').build()));
    }
}
