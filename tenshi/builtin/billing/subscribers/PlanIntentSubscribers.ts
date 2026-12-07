import { ModuleEventBus } from "@TenshiJS/modules/defineModule";
import { PlanIntentService } from "@TenshiJS/billing/PlanIntent";

/*
    The plan a person chose before paying (plan_intent, see tenshi/billing/PlanIntent.ts) is only a wish, so it goes away on its own
    when the wish comes true or the person decides something else:

      subscription.activated   a subscription was born (a free trial, a payment, or a plan given by an admin) for the payer
      subscription.changed     the payer picked another plan (an upgrade now or a downgrade that waits for the end of the period)

    The payer of the subscription is the person who owns the choice (in multi-tenant mode the subscription belongs to the company,
    the choice to the person). A failure here never reaches the payment: the event bus logs it and goes on.
*/

/** Registers the subscribers of the module billing about the plan chosen before paying. */
export function registerPlanIntentSubscribers(bus: ModuleEventBus): void {
    const planIntents = new PlanIntentService();
    bus.on("subscription.activated", async (event) => { await planIntents.clear(event.userId); }, { name: "billing:plan-intent-activated" });
    bus.on("subscription.changed", async (event) => { await planIntents.clear(event.userId); }, { name: "billing:plan-intent-changed" });
}
