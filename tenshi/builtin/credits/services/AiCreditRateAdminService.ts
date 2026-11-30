import { EntityManager } from "typeorm";
import { AiCreditRate } from "@TenshiJS/entity/AiCreditRate";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { CreditError } from "@TenshiJS/credits/CreditErrors";
import { RateInput } from "@TenshiJS/builtin/credits/validations/CreditValidations";

/*
    The admin side of the rates of the models: credits per million tokens. Every change
    is one transaction and an event the audit always writes (ai_credit_rate.*). The default rate
    "*" / "*" is what a model without a rate costs: it is edited, never deleted. A deleted rate can
    be added again (the same row comes back with the new numbers).
*/

/** The provider and model of the default rate. */
export const DEFAULT_RATE = "*";

export class AiCreditRateAdminService {

    private async lock(manager: EntityManager, id: number): Promise<AiCreditRate> {
        const rate = await manager.findOne(AiCreditRate, { where: { id, is_deleted: false }, lock: { mode: "pessimistic_write" } });
        if (rate === null) throw new CreditError("not_found", "The credit rate does not exist");
        return rate;
    }

    async find(id: number): Promise<AiCreditRate> {
        return withTransaction(manager => this.lock(manager, id));
    }

    async list(): Promise<AiCreditRate[]> {
        return withTransaction(manager => manager.find(AiCreditRate, { where: { is_deleted: false }, order: { provider: "ASC", model: "ASC" } }));
    }

    async create(input: RateInput, context: EventContext): Promise<number> {
        return withTransaction(async (manager) => {
            const existing = await manager.findOne(AiCreditRate, { where: { provider: input.provider, model: input.model }, lock: { mode: "pessimistic_write" } });
            if (existing !== null && !existing.is_deleted) {
                throw new CreditError("in_use", `There is already a rate for ${input.provider}/${input.model}: edit it (PUT /ai_credit_rate/edit?id=${existing.id})`);
            }
            const rate = await manager.save(AiCreditRate, Object.assign(existing ?? new AiCreditRate(), { cached_input_per_million: null, ...input, is_deleted: false }));
            await eventBus.publish("ai_credit_rate.created", { id: rate.id, changes: { ...input }, context });
            return rate.id;
        });
    }

    async update(id: number, input: RateInput, context: EventContext): Promise<void> {
        await withTransaction(async (manager) => {
            const rate = await this.lock(manager, id);
            await manager.save(AiCreditRate, Object.assign(rate, input));
            await eventBus.publish("ai_credit_rate.updated", { id, changes: { ...input }, context });
        });
    }

    async remove(id: number, context: EventContext): Promise<void> {
        await withTransaction(async (manager) => {
            const rate = await this.lock(manager, id);
            if (rate.provider === DEFAULT_RATE && rate.model === DEFAULT_RATE) {
                throw new CreditError("in_use", "The default rate (\"*\" / \"*\") is what a model without a rate costs: edit it instead");
            }
            await manager.update(AiCreditRate, { id }, { is_deleted: true });
            await eventBus.publish("ai_credit_rate.deleted", { id, changes: { is_deleted: true }, context });
        });
    }
}
