import { EntityManager } from "typeorm";
import { AiCreditRate } from "@TenshiJS/entity/AiCreditRate";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { CreditError } from "@TenshiJS/credits/CreditErrors";
import { RateInput } from "@TenshiJS/builtin/credits/validations/CreditValidations";
import { marginGuard } from "@TenshiJS/ai/margin/MarginGuard";
import { getMarginService } from "@TenshiJS/ai/margin/MarginService";

/*
    The admin side of the rates of the models: credits per million tokens. Every change
    is one transaction and an event the audit always writes (ai_credit_rate.*). The default rate
    "*" / "*" is what a model without a rate costs: it is edited, never deleted. A deleted rate can
    be added again (the same row comes back with the new numbers).

    3.1.2 "never at a loss" (module credits on): a rate that leaves a model it prices below
    AI.MARGIN.MIN_PERCENT is not saved (the answer says the smallest rate that keeps it), and
    deleting a rate cannot leave a model on a cheaper default below its margin.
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
            await this.assertMargin(manager, rate.provider, rate.model);
            await eventBus.publish("ai_credit_rate.created", { id: rate.id, changes: { ...input }, context });
            return rate.id;
        }).finally(() => getMarginService().invalidate());
    }

    /** Rule 2: every model this rate prices keeps the minimum margin (else nothing is saved). */
    private async assertMargin(manager: EntityManager, provider: string, model: string): Promise<void> {
        const problems = await marginGuard.rateProblems(manager, provider, model);
        if (problems.length > 0) throw new CreditError("invalid", `This rate sells AI below its cost: ${problems.join("; ")}`);
    }

    async update(id: number, input: RateInput, context: EventContext): Promise<void> {
        await withTransaction(async (manager) => {
            const rate = await this.lock(manager, id);
            await manager.save(AiCreditRate, Object.assign(rate, input));
            await this.assertMargin(manager, rate.provider, rate.model);
            await eventBus.publish("ai_credit_rate.updated", { id, changes: { ...input }, context });
        }).finally(() => getMarginService().invalidate());
    }

    async remove(id: number, context: EventContext): Promise<void> {
        await withTransaction(async (manager) => {
            const rate = await this.lock(manager, id);
            if (rate.provider === DEFAULT_RATE && rate.model === DEFAULT_RATE) {
                throw new CreditError("in_use", "The default rate (\"*\" / \"*\") is what a model without a rate costs: edit it instead");
            }
            const before = await marginGuard.before(manager);
            await manager.update(AiCreditRate, { id }, { is_deleted: true });
            const problems = await marginGuard.changeProblems(manager, before);
            if (problems.length > 0) throw new CreditError("invalid", `Without this rate the models would take a cheaper one: ${problems.join("; ")}`);
            await eventBus.publish("ai_credit_rate.deleted", { id, changes: { is_deleted: true }, context });
        }).finally(() => getMarginService().invalidate());
    }
}
