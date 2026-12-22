import { EntityManager } from "typeorm";
import { AiCreditRate } from "@TenshiJS/entity/AiCreditRate";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { CreditError } from "@TenshiJS/credits/CreditErrors";
import { RateInput } from "@TenshiJS/builtin/credits/validations/CreditValidations";
import { marginGuard } from "@TenshiJS/ai/margin/MarginGuard";
import { getMarginService } from "@TenshiJS/ai/margin/MarginService";
import { NATIVE_PROVIDERS, OPENAI_COMPATIBLE_PROVIDERS, configuredModels } from "@TenshiJS/ai/AIConfig";
import ConfigManager from "@TenshiJS/config/ConfigManager";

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

/** A provider the editor of the rates offers, with its models (configured: an AI profile of this app uses it). */
export interface RateProviderOption {
    provider: string;
    configured: boolean;
    models: Array<{ model: string; configured: boolean }>;
}

/**
 * What the editor of the rates offers instead of asking for codes: every provider Tenshi knows, and for each one the models
 * the AI profiles of this app use and the ones that already have a rate. The configured ones go first; "*" (any) is never
 * listed, the screen says it in words.
 */
export function rateOptionsOf(configured: Array<{ provider: string; model: string }>, rated: Array<{ provider: string; model: string }>,
                              known: readonly string[]): RateProviderOption[] {
    const providers = new Map<string, RateProviderOption>();
    const providerOf = (name: string): RateProviderOption => {
        const found = providers.get(name) ?? { provider: name, configured: false, models: [] };
        providers.set(name, found);
        return found;
    };
    for (const { provider, model } of configured) {
        const option = providerOf(provider);
        option.configured = true;
        const existing = option.models.find(item => item.model === model);
        if (existing) existing.configured = true; else option.models.push({ model, configured: true });
    }
    for (const { provider, model } of rated) {
        if (provider === DEFAULT_RATE) continue;
        const option = providerOf(provider);
        if (model !== DEFAULT_RATE && !option.models.some(item => item.model === model)) option.models.push({ model, configured: false });
    }
    for (const name of known) providerOf(name);
    const order = (a: { configured: boolean }, b: { configured: boolean }) => Number(b.configured) - Number(a.configured);
    return [...providers.values()]
        .map(option => ({ ...option, models: [...option.models].sort((a, b) => order(a, b) || a.model.localeCompare(b.model)) }))
        .sort((a, b) => order(a, b) || Number(b.models.length > 0) - Number(a.models.length > 0) || a.provider.localeCompare(b.provider));
}

export class AiCreditRateAdminService {

    private async lock(manager: EntityManager, id: number): Promise<AiCreditRate> {
        const rate = await manager.findOne(AiCreditRate, { where: { id, is_deleted: false }, lock: { mode: "pessimistic_write" } });
        if (rate === null) throw new CreditError("not_found", "The credit rate does not exist");
        return rate;
    }

    async find(id: number): Promise<AiCreditRate> {
        return withTransaction(manager => this.lock(manager, id));
    }

    /** GET /ai_credit_rate/options: the providers and models to choose from (see rateOptionsOf). */
    async options(): Promise<RateProviderOption[]> {
        const ai = ConfigManager.getInstance().getConfig().AI;
        const rated = (await this.list()).map(rate => ({ provider: rate.provider, model: rate.model }));
        return rateOptionsOf(configuredModels(ai), rated, [...Object.keys(NATIVE_PROVIDERS), ...Object.keys(OPENAI_COMPATIBLE_PROVIDERS)]);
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
