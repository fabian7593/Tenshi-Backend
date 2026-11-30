import { CreditPack } from "@TenshiJS/entity/CreditPack";
import { Request, IAdapterFromBody } from "@TenshiJS/modules/index";

/**
 * The pack of credits as the routes answer it (made with the generator of automation/, then
 * adapted: the body is checked by CreditValidations.parsePackBody; the dates and is_deleted are the
 * server's).
 */
export default class CreditPackDTO implements IAdapterFromBody {
    req: Request;

    constructor(req: Request) {
        this.req = req;
    }

    // POST and PUT: the body as it came (parsePackBody checks every field)
    entityFromPostBody(): CreditPack {
        return Object.assign(new CreditPack(), this.req.body);
    }

    entityFromPutBody(): CreditPack {
        return Object.assign(new CreditPack(), this.req.body);
    }

    // GET
    entityToResponse(entity: CreditPack): any {
        return {
            id: entity.id,
            name: entity.name,
            credits: entity.credits,
            price: entity.price,
            currency: entity.currency,
            is_active: Boolean(entity.is_active),
            sort_order: entity.sort_order,
            created_date: entity.created_date,
            updated_date: entity.updated_date,
        };
    }

    entitiesToResponse(entities: CreditPack[]): any[] {
        return entities.map(entity => this.entityToResponse(entity));
    }
}
