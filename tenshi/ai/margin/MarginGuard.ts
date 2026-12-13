import { EntityManager } from "typeorm";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { MarginReport, ModelMargin, PlanMargin, getMarginService } from "tenshi/ai/margin/MarginService";

/*
    3.1.2 "never at a loss": what the admin services check inside the transaction that saves a
    rate, a pack or a plan, after writing it and before the commit (a problem throws and nothing is
    saved). Only with the module credits on: without it nothing sells AI.

      rate    every model that takes this rate keeps the minimum margin (rule 2)
      pack    a cheaper credit lowers the value of every credit: no model that had margin loses it
      plan    a plan never gives more AI than it pays (rule 4), and no model loses its margin

    A model or plan that was already below before the change is not blamed on an unrelated change
    (the price of a provider may have risen): it stays blocked until its own rate or plan is fixed.
*/

const percent = (value: number | null) => value === null ? "unknown" : `${Math.round(value * 1000) / 10} %`;

/** What a model needs: its margin now and the smallest rate that keeps the minimum. */
function describeModel(model: ModelMargin, minPercent: number): string {
    const needed = model.minRate === null ? "" :
        `: at least ${model.minRate.inputPerMillion} credits per million input tokens and ${model.minRate.outputPerMillion} per million output tokens`;
    return `${model.provider}/${model.model} would keep a margin of ${percent(model.margin)} and the minimum is ${minPercent} % (AI.MARGIN.MIN_PERCENT)${needed}`;
}

function describePlan(plan: PlanMargin, maxPercent: number): string {
    const cost = `its ${plan.credits} credits can cost US$ ${plan.maxAiCostUsd.toFixed(2)} in the most expensive model`;
    if (plan.lifetime) return `The plan ${plan.code} is paid once and gives AI credits every period: ${cost} forever. Sell its AI as packs, or give it no credits`;
    if (plan.priceUsd === null) return `The plan ${plan.code} is priced in ${plan.currency}, which has no rate in AI.MARGIN.USD_RATES: its AI cost cannot be checked`;
    if (plan.priceUsd <= 0) return `The plan ${plan.code} is free and ${cost}: a free plan only gives credits for models that cost nothing (a local model)`;
    return `The plan ${plan.code}: ${cost}, ${percent((plan.percent ?? 0) / 100)} of its price of US$ ${plan.priceUsd.toFixed(2)} a period; the most is ${maxPercent} % (AI.MARGIN.PLAN_MAX_PERCENT)`;
}

export class MarginGuard {
    /** The report before a change ([manager] of its transaction), or null when the module credits is off. */
    async before(manager: EntityManager): Promise<MarginReport | null> {
        return isModuleActive("credits") ? getMarginService().read(manager) : null;
    }

    /** Rule 2: after saving the rate of [provider]/[model], the models it prices keep the minimum margin. */
    async rateProblems(manager: EntityManager, provider: string, model: string): Promise<string[]> {
        if (!isModuleActive("credits")) return [];
        const after = await getMarginService().read(manager);
        return after.models
            .filter(entry => entry.reason === "below_margin" && entry.rateRow?.provider === provider && entry.rateRow?.model === model)
            .map(entry => describeModel(entry, after.minPercent));
    }

    /**
     * After a pack or a plan changed: the models that had their margin keep it, the plans that gave
     * no AI away still do not, and the plan [planId] that changed (if any) gives none away.
     */
    async changeProblems(manager: EntityManager, before: MarginReport | null, planId: number | null = null): Promise<string[]> {
        if (before === null || !isModuleActive("credits")) return [];
        const after = await getMarginService().read(manager);
        const problems: string[] = [];
        for (const model of after.models) {
            const was = before.models.find(entry => entry.provider === model.provider && entry.model === model.model);
            if (model.reason === "below_margin" && was !== undefined && was.reason !== "below_margin") problems.push(describeModel(model, after.minPercent));
        }
        for (const plan of after.plans) {
            if (plan.ok) continue;
            const was = before.plans.find(entry => entry.planId === plan.planId && entry.priceId === plan.priceId);
            if (plan.planId === planId || was === undefined || was.ok) problems.push(describePlan(plan, after.planMaxPercent));
        }
        return problems;
    }
}

export const marginGuard = new MarginGuard();
