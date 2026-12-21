import ConfigManager from "tenshi/config/ConfigManager";
import { ownerPlanOf } from "tenshi/billing/OwnerPlan";
import { getPlan } from "tenshi/billing/Plans";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { runWithTenant } from "tenshi/tenancy/TenantContext";
import type { WebhookSpace } from "tenshi/webhooks/WebhookEndpointRepository";

/*
    Phase 4: who may use the webhooks, by plan. The super admin decides which plans include them: the feature "webhooks" in the
    features of a plan (the editor of plans). It only counts while the module billing is on and WEBHOOKS.BY_PLAN is true:

      - the platform (the super admin) may always use them;
      - a company (or a person, without companies) whose plan has the feature: on;
      - an owner with no plan at all (no subscription and no default plan): on, as the AI does;
      - otherwise "not_in_plan": the screens show "Change plan", the routes that create or send answer 403, and the events of that
        company are not sent to its destinations.
*/

/** The feature of a plan that includes the webhooks. */
export const WEBHOOKS_FEATURE = "webhooks";

export type WebhookAccessState = "on" | "not_in_plan";

/** Whether the plans decide now (billing on and WEBHOOKS.BY_PLAN). */
export function webhooksByPlan(): boolean {
    return ConfigManager.getInstance().getConfig().WEBHOOKS.BY_PLAN !== false && isModuleActive("billing");
}

async function stateOfOwner(ownerId: string): Promise<WebhookAccessState> {
    const { code } = await ownerPlanOf(ownerId);
    const plan = await getPlan(code);
    return plan === null || plan.features.includes(WEBHOOKS_FEATURE) ? "on" : "not_in_plan";
}

/** What the plan of [space] allows. A company is read inside its own context (it may be called by a job, with no request). */
export async function webhookStateOf(space: WebhookSpace): Promise<WebhookAccessState> {
    if (space.kind === "platform" || !webhooksByPlan()) return "on";
    if (space.kind === "organization") return runWithTenant(space.organizationId, () => stateOfOwner(space.organizationId));
    return stateOfOwner(space.userId);
}
