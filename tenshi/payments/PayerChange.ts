import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { withTransaction } from "tenshi/persistance/Transaction";
import { runWithTenant } from "tenshi/tenancy/TenantContext";
import { ownerOfOrganization } from "tenshi/billing/BillingOwner";
import { EventContext, PayerChangePayload } from "tenshi/events/TenshiEvents";
import { autoPayService } from "tenshi/credits/AutoPay";
import { organizationOwner } from "tenshi/credits/CreditOwner";
import { paymentServices } from "tenshi/payments";

/*
    A company changes hands (its owner hands it to a member, an agency hands a workspace to its client). The cards belong to the company
    (payment_methods.owner_id), but a person put each one there: without this, the plan would go on charging the card of who left.

    In the transaction of the hand-over, so nobody is ever charged after it:

      the cards          the ones the people who leave saved are taken out, and their provider forgets them after the commit. The ones of
                         anybody else stay. A card the new owner had already saved there becomes the principal.
      the plan           goes on until the day it is paid. Tenshi forgets the card that was going to pay it, and a provider that renews by
                         itself (Stripe, PayPal "automatic") is told to stop: it charges the account of who left.
      the AI credits     the automatic purchase that card paid is turned off: the new owner did not choose it.

    The answer goes in the event of the hand-over: the notices tell the new owner until when the plan is paid, and the old one that their card
    is out. Without the module payments nothing charges by itself and there is nothing to do.
*/

export interface PayersLeaving {
    organizationId: string;
    /** The people whose cards stop paying (the old owner, or the people of the agency) */
    from: string[];
    /** The new owner */
    to: string;
}

const NOTHING: PayerChangePayload = { cardsRemoved: 0, payBefore: null, cardRenews: false, autoPayStopped: false };

export async function releasePayers(leaving: PayersLeaving, context: EventContext): Promise<PayerChangePayload> {
    if (!isModuleActive("payments") || leaving.from.length === 0) return NOTHING;
    const { organizationId, from, to } = leaving;
    return withTransaction(manager => runWithTenant(organizationId, async () => {
        const { methods, subscriptions } = paymentServices();
        const owner = ownerOfOrganization(organizationId, to);
        // The subscription is locked before the cards: the order of a payment that succeeds
        const current = await subscriptions.lockCurrent(owner.ownerId, manager);
        const cards = await methods.releaseCardsOf(owner, from, manager, context);
        const plan = await subscriptions.payerLeft(current, from, to, cards, manager, context);
        const autoPayStopped = isModuleActive("credits")
            && await autoPayService().payerLeft(organizationOwner(organizationId), from, to, cards.principalLeft !== null, manager);
        // Inside the transaction: they wait for the commit
        await cards.events.publish();
        await plan.events.publish();
        return { cardsRemoved: cards.gone.length, payBefore: plan.payBefore, cardRenews: plan.cardRenews, autoPayStopped };
    }));
}
