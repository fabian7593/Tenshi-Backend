import { CreditActionPrice } from "@TenshiJS/entity/CreditActionPrice";
import { Request, IAdapterFromBody } from "@TenshiJS/modules/index";
import { isDeclaredCreditAction } from "@TenshiJS/credits/CreditActions";
import { editableTranslations } from "@TenshiJS/i18n/Translations";

/**
 * 2.1p.2: the price of an action as the admin routes answer it: the original texts and, apart, their translations. declared = the code still charges it (false: the action left the
 * code; its row stays and nothing charges it). The body is checked by CreditValidations.parseActionPriceBody.
 */
export default class CreditActionPriceDTO implements IAdapterFromBody {
    req: Request;

    constructor(req: Request) {
        this.req = req;
    }

    // PUT: the body as it came (parseActionPriceBody checks every field)
    entityFromPostBody(): CreditActionPrice {
        return Object.assign(new CreditActionPrice(), this.req.body);
    }

    entityFromPutBody(): CreditActionPrice {
        return Object.assign(new CreditActionPrice(), this.req.body);
    }

    // GET
    entityToResponse(entity: CreditActionPrice): any {
        return {
            id: entity.id,
            code: entity.code,
            name: entity.name,
            description: entity.description,
            translations: editableTranslations(entity),
            credits: entity.credits,
            is_active: entity.is_active,
            declared: isDeclaredCreditAction(entity.code),
            created_date: entity.created_date,
            updated_date: entity.updated_date,
        };
    }

    entitiesToResponse(entities: CreditActionPrice[]): any[] {
        return entities.map(entity => this.entityToResponse(entity));
    }
}
