import { EntityManager } from "typeorm";
import { CreditPack } from "@TenshiJS/entity/CreditPack";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { CreditError } from "@TenshiJS/credits/CreditErrors";
import { translationsAfter } from "@TenshiJS/i18n/Translations";
import { PackInput } from "@TenshiJS/builtin/credits/validations/CreditValidations";

/*
    The admin side of the packs of credits. Every change is one transaction and an event
    the audit always writes (credit_pack.created, credit_pack.updated, credit_pack.deleted). What a
    pack sells (credits, price, currency) never changes; deleting is logical (is_deleted), so the
    payments that bought it keep making sense.
*/
export class CreditPackAdminService {

    private async lock(manager: EntityManager, id: number): Promise<CreditPack> {
        const pack = await manager.findOne(CreditPack, { where: { id, is_deleted: false }, lock: { mode: "pessimistic_write" } });
        if (pack === null) throw new CreditError("not_found", "The credit pack does not exist");
        return pack;
    }

    async find(id: number): Promise<CreditPack> {
        return withTransaction(manager => this.lock(manager, id));
    }

    /** Every pack (the admin), or only the ones on sale ([onSale]: GET /me/credits/packs). */
    async list(onSale: boolean): Promise<CreditPack[]> {
        return withTransaction(manager => manager.find(CreditPack, {
            where: onSale ? { is_deleted: false, is_active: true } : { is_deleted: false }, order: { sort_order: "ASC", id: "ASC" },
        }));
    }

    async create(input: PackInput, context: EventContext): Promise<number> {
        return withTransaction(async (manager) => {
            const pack = await manager.save(CreditPack, Object.assign(new CreditPack(), { is_active: true, sort_order: 0, ...input, translations: translationsAfter(null, input.translations) }));
            await eventBus.publish("credit_pack.created", { id: pack.id, changes: { ...input }, context });
            return pack.id;
        });
    }

    /** The name, its translations, is_active and sort_order (what it sells never changes). */
    async update(id: number, input: PackInput, context: EventContext): Promise<void> {
        await withTransaction(async (manager) => {
            const pack = await this.lock(manager, id);
            await manager.save(CreditPack, Object.assign(pack, { ...input, translations: translationsAfter(pack.translations, input.translations) }));
            await eventBus.publish("credit_pack.updated", { id, changes: { ...input }, context });
        });
    }

    async remove(id: number, context: EventContext): Promise<void> {
        await withTransaction(async (manager) => {
            await this.lock(manager, id);
            await manager.update(CreditPack, { id }, { is_deleted: true });
            await eventBus.publish("credit_pack.deleted", { id, changes: { is_deleted: true }, context });
        });
    }
}
