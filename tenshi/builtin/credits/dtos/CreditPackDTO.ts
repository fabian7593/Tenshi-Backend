import { CreditPack } from "@TenshiJS/entity/CreditPack";
import { Request, IAdapterFromBody } from "@TenshiJS/modules/index";
import type { Language } from "@TenshiJS/i18n/Languages";
import { editableTranslations, textIn } from "@TenshiJS/i18n/Translations";

/** A pack with its name in [language] (null: the original): what GET /me/credits/packs answers to a person. */
export function packToResponse(pack: CreditPack, language: Language | null): Record<string, unknown> {
    return {
        id: pack.id,
        name: textIn(pack, language).name,
        credits: pack.credits,
        price: pack.price,
        currency: pack.currency,
        is_active: Boolean(pack.is_active),
        sort_order: pack.sort_order,
        created_date: pack.created_date,
        updated_date: pack.updated_date,
    };
}

/**
 * The pack of credits as the admin routes answer it (made with the generator of automation/, then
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

    // GET of the admin: the original name and, apart, its translations
    entityToResponse(entity: CreditPack): any {
        return { ...packToResponse(entity, null),translations: editableTranslations(entity) };
    }

    entitiesToResponse(entities: CreditPack[]): any[] {
        return entities.map(entity => this.entityToResponse(entity));
    }
}
