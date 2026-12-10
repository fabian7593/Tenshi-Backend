import { eventBus } from "tenshi/events/EventBus";
import { EventContext, SubscriptionEventPayload, TenshiEventMap } from "tenshi/events/TenshiEvents";
import { systemContext } from "tenshi/events/EventContext";
import { Subscription } from "tenshi/entity/Subscription";

/*
    Events are published AFTER the transaction commits (a subscriber must never see a change that is
    later rolled back). So the billing and payment services collect them while they work and publish
    them at the end:

        const events = new PendingEvents();
        await withTransaction(async (manager) => { ...; events.add("subscription.activated", subscriptionEvent(sub)); });
        await events.publish();
*/

export class PendingEvents {
    private readonly items: Array<{ name: keyof TenshiEventMap; payload: any }> = [];

    add<K extends keyof TenshiEventMap>(name: K, payload: TenshiEventMap[K]): void {
        this.items.push({ name, payload });
    }

    /** Adds the events of another list (a service that collected its own). */
    addAll(other: PendingEvents): void {
        this.items.push(...other.items);
    }

    names(): string[] {
        return this.items.map(item => String(item.name));
    }

    async publish(): Promise<void> {
        for (const item of this.items.splice(0)) {
            await eventBus.publish(item.name, item.payload);
        }
    }
}

/** The payload of a subscription event. */
export function subscriptionEvent(subscription: Subscription, context: EventContext = systemContext()): SubscriptionEventPayload {
    return {
        subscriptionId: subscription.id,
        userId: subscription.user_id,
        planCode: subscription.plan_code,
        priceId: subscription.price_id ?? null,
        organizationId: subscription.tenant_id ?? null,
        status: subscription.status,
        periodEnd: new Date(subscription.current_period_end).toISOString(),
        ...(subscription.complimentary ? { complimentary: true } : {}),
        ...(subscription.quantity !== null && subscription.quantity !== undefined ? { quantity: Number(subscription.quantity) } : {}),
        context,
    };
}
