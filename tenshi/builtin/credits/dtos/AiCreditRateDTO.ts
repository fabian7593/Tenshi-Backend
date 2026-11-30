import { AiCreditRate } from "@TenshiJS/entity/AiCreditRate";
import { Request, IAdapterFromBody } from "@TenshiJS/modules/index";

/**
 * The rate of a model as the routes answer it (made with the generator of automation/, then
 * adapted: the body is checked by CreditValidations.parseRateBody; the dates and is_deleted are the
 * server's).
 */
export default class AiCreditRateDTO implements IAdapterFromBody {
    req: Request;

    constructor(req: Request) {
        this.req = req;
    }

    // POST and PUT: the body as it came (parseRateBody checks every field)
    entityFromPostBody(): AiCreditRate {
        return Object.assign(new AiCreditRate(), this.req.body);
    }

    entityFromPutBody(): AiCreditRate {
        return Object.assign(new AiCreditRate(), this.req.body);
    }

    // GET
    entityToResponse(entity: AiCreditRate): any {
        return {
            id: entity.id,
            provider: entity.provider,
            model: entity.model,
            input_per_million: entity.input_per_million,
            output_per_million: entity.output_per_million,
            cached_input_per_million: entity.cached_input_per_million,
            created_date: entity.created_date,
            updated_date: entity.updated_date,
        };
    }

    entitiesToResponse(entities: AiCreditRate[]): any[] {
        return entities.map(entity => this.entityToResponse(entity));
    }
}
