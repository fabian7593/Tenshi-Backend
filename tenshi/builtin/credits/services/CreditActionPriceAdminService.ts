import { getMarginService } from "@TenshiJS/ai/margin/MarginService";
import { EntityManager } from "typeorm";
import { CreditActionPrice } from "@TenshiJS/entity/CreditActionPrice";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { bumpStamp } from "@TenshiJS/cache/VersionStamps";
import { CreditError } from "@TenshiJS/credits/CreditErrors";
import { translationsAfter } from "@TenshiJS/i18n/Translations";
import { creditActionPrices } from "@TenshiJS/credits/CreditActions";
import { ActionPriceInput } from "@TenshiJS/builtin/credits/validations/CreditValidations";

/*
    Phase 2.1p.2: the admin side of the prices of the actions (credit_action_prices). The code declares the actions
    (declareCreditAction) and the start adds their rows: the platform only edits the price, the name, the description (and
    their translations) and whether the action is active. There is no route to add or delete one: an action exists while the code charges it.
    Every edit is one transaction, an event the audit always writes (credit_action_price.updated) and a bump of the version
    stamp "cache:credit_action_prices", so the next charge in every process uses the new price.
*/
export class CreditActionPriceAdminService {

    private async lock(manager: EntityManager, id: number): Promise<CreditActionPrice> {
        const price = await manager.findOne(CreditActionPrice, { where: { id }, lock: { mode: "pessimistic_write" } });
        if (price === null) throw new CreditError("not_found", "The price of the action does not exist");
        return price;
    }

    async find(id: number): Promise<CreditActionPrice> {
        const price = await withTransaction(manager => manager.findOne(CreditActionPrice, { where: { id } }));
        if (price === null) throw new CreditError("not_found", "The price of the action does not exist");
        return price;
    }

    async list(): Promise<CreditActionPrice[]> {
        return withTransaction(manager => manager.find(CreditActionPrice, { order: { code: "ASC" } }));
    }

    async update(id: number, input: ActionPriceInput, context: EventContext): Promise<void> {
        await withTransaction(async (manager) => {
            const price = await this.lock(manager, id);
            await manager.save(CreditActionPrice, Object.assign(price, { ...input, translations: translationsAfter(price.translations, input.translations) }));
            await bumpStamp("cache:credit_action_prices", manager);
            await eventBus.publish("credit_action_price.updated", { id, changes: { code: price.code, ...input }, context });
        });
        // This process forgets the old prices once the change is committed (the others follow the stamp)
        await creditActionPrices().invalidate();
        // 3.1.26: the margins look at the price of a search of the web
        getMarginService().invalidate();
    }
}
