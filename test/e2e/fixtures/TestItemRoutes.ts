import { Request, Response } from 'express';
import GenericRoutes from '@TenshiJS/generics/Route/GenericRoutes';
import GenericController from '@TenshiJS/generics/Controller/GenericController';
import RequestHandlerBuilder from '@TenshiJS/generics/RequestHandler/RequestHandlerBuilder';
import IAdapterFromBody from '@TenshiJS/generics/Adapter/IAdapterFromBody';
import { asyncWrapper } from '@TenshiJS/middlewares/ErrorHandlerMiddleware';
import { TestItem } from '../../support/entities/TestItem';

/** Module name of the fixture in the roles of the e2e tests. */
export const TEST_ITEM_MODULE = 'TEST_ITEM';

class TestItemDTO implements IAdapterFromBody {
    constructor(private readonly req: Request) {}

    private build(source: any, isCreating: boolean): TestItem {
        const entity = new TestItem();
        source = source ?? {};
        entity.code = source.code;
        entity.name = source.name;
        entity.tenant = source.tenant;
        if (!isCreating) entity.updated_date = new Date();
        return entity;
    }

    entityFromPostBody() { return this.build(this.req.body, true); }
    entityFromPutBody() { return this.build(this.req.body, false); }
    entityFromObject(obj: any, isCreating: boolean = true) { return this.build(obj, isCreating); }
    entityToResponse(entity: TestItem) {
        return { id: entity.id, code: entity.code, name: entity.name, tenant: entity.tenant, user_id: entity.user_id };
    }
    entitiesToResponse(entities: TestItem[] | null) { return (entities ?? []).map(e => this.entityToResponse(e)); }
}

/**
 * A generic sample module for the e2e tests: CRUD on TestItem where the CUSTOMER role only
 * reaches its own rows (dynamic role validation by user_id), plus a few routes for the
 * security cases.
 */
export class TestItemRoutes extends GenericRoutes {
    constructor() {
        super(new GenericController(TestItem), '/test_item');
    }

    private builder(req: Request, res: Response, method: string) {
        return new RequestHandlerBuilder(res, req)
            .setAdapter(new TestItemDTO(req))
            .setMethod(method)
            .isValidateRole(TEST_ITEM_MODULE)
            .setDynamicRoleValidationByEntityField([['CUSTOMER', 'user_id']]);
    }

    protected initializeRoutes() {
        const name = this.getRouterName();

        this.router.get(`${name}/get`, async (req: Request, res: Response) => {
            this.getController().getById(this.builder(req, res, 'getTestItem').isLogicalDelete().build());
        });

        this.router.get(`${name}/get_all`, async (req: Request, res: Response) => {
            this.getController().getAll(this.builder(req, res, 'getTestItems').isLogicalDelete().build());
        });

        this.router.post(`${name}/add`, async (req: Request, res: Response) => {
            this.getController().insert(this.builder(req, res, 'insertTestItem')
                .setRequiredFiles([req.body?.code, req.body?.name]).build());
        });

        this.router.put(`${name}/edit`, async (req: Request, res: Response) => {
            this.getController().update(this.builder(req, res, 'updateTestItem').isLogicalDelete().build());
        });

        this.router.delete(`${name}/delete`, async (req: Request, res: Response) => {
            this.getController().delete(this.builder(req, res, 'deleteTestItem').isLogicalDelete().build());
        });

        this.router.post(`${name}/delete_multiple`, async (req: Request, res: Response) => {
            this.getController().deleteMultiple(this.builder(req, res, 'deleteTestItems').isLogicalDelete().build());
        });

        // Listed in REQUEST_WITHOUT_JWT by the e2e test, but it validates roles: without JWT it must be refused
        this.router.get(`${name}/public_list`, async (req: Request, res: Response) => {
            this.getController().getAll(this.builder(req, res, 'publicTestItems').isLogicalDelete().build());
        });

        // A private route whose path contains "/login" (it was public with the old substring rule)
        this.router.get(`/auth/login_history`, async (req: Request, res: Response) => {
            this.getController().getAll(this.builder(req, res, 'loginHistory').build());
        });

        // A handler that fails unexpectedly: the client must get a generic answer
        this.router.get(`${name}/boom`, asyncWrapper(async () => {
            throw new Error("ER_NO_SUCH_TABLE: Table 'internal_secret_table' doesn't exist");
        }));
    }
}
