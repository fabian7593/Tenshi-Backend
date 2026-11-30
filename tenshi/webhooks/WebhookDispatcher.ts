import ConfigManager from "tenshi/config/ConfigManager";
import { WebhookEndpoint } from "tenshi/entity/WebhookEndpoint";
import { WebhookDelivery } from "tenshi/entity/WebhookDelivery";
import { EventBus, eventBus } from "tenshi/events/EventBus";
import { TenshiEventMap } from "tenshi/events/TenshiEvents";
import { isSuperAdminRole } from "tenshi/generics/Validation/GenericValidation";
import { jobQueue } from "tenshi/queue/JobQueue";
import { randomToken } from "tenshi/security/randomTokens";
import { WebhookEndpointRepository } from "tenshi/webhooks/WebhookEndpointRepository";
import { WebhookDeliveryRepository } from "tenshi/webhooks/WebhookDeliveryRepository";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";

/*
    From an event of the bus to the webhooks of the endpoints that want it.

        eventBus.publish("payment.succeeded", {...})
          -> for each active endpoint subscribed to it (or to "*"):
               a row in webhook_deliveries + a job "webhook.deliver" (the worker sends it, with retries)

    Which events: WEBHOOKS.EVENTS (re-read when the configuration changes). Whose events: an endpoint
    of the administrator (SERVER.SUPER_ADMIN_ROLE) gets every event; any other endpoint only the events
    about its owner (payload.userId), so nobody receives the payments of another user.

    What is sent (the "envelope"), the same for every endpoint of one event:
        { "id": "evt_...", "type": "payment.succeeded", "created_at": "2026-...Z", "data": { ...payload without context } }
    The context of the event (IP, request id) never leaves the server.
*/

/** The job type of one delivery. */
export const WEBHOOK_DELIVER_JOB = "webhook.deliver";

/** The event a ping sends. */
export const WEBHOOK_PING_EVENT = "webhook.ping";

/** The body of a delivery. */
export function buildEnvelope(eventId: string, type: string, payload: unknown, createdAt: Date = new Date()): string {
    const data: Record<string, unknown> = payload !== null && typeof payload === "object" ? { ...(payload as Record<string, unknown>) } : { value: payload };
    delete data.context;
    return JSON.stringify({ id: eventId, type, created_at: createdAt.toISOString(), data });
}

/** A new id for one occurrence of an event. */
export function newEventId(): string {
    return `evt_${randomToken(18)}`;
}

/** Whether an endpoint receives an event about [payloadUserId]. */
export function endpointMayReceive(endpoint: WebhookEndpoint, ownerRole: string | null, payloadUserId: unknown): boolean {
    if (isSuperAdminRole(ownerRole)) return true;
    return payloadUserId !== undefined && payloadUserId !== null && String(payloadUserId) === String(endpoint.user_id);
}

export class WebhookDispatcher {
    constructor(private readonly endpoints: WebhookEndpointRepository = new WebhookEndpointRepository(),
                private readonly deliveries: WebhookDeliveryRepository = new WebhookDeliveryRepository()) {}

    /** Creates the deliveries of one event and puts them in the queue. Answers how many. */
    async dispatch(event: string, payload: any): Promise<number> {
        const config = ConfigManager.getInstance().getConfig();
        if (!isModuleActive("webhooks") || !config.WEBHOOKS.EVENTS.includes(event)) return 0;
        const targets = (await this.endpoints.activeForEvent(event))
            .filter(({ endpoint, ownerRole }) => endpointMayReceive(endpoint, ownerRole, payload?.userId));
        if (targets.length === 0) return 0;

        const eventId = newEventId();
        const body = buildEnvelope(eventId, event, payload);
        for (const { endpoint } of targets) {
            await this.queueDelivery(endpoint.id, event, eventId, body);
        }
        return targets.length;
    }

    /** One delivery of [body] to one endpoint, and its job. */
    async queueDelivery(endpointId: number, event: string, eventId: string, body: string): Promise<WebhookDelivery> {
        const config = ConfigManager.getInstance().getConfig();
        const delivery = await this.deliveries.createDelivery({ endpoint_id: endpointId, event, event_id: eventId, payload: body });
        await jobQueue.enqueue(WEBHOOK_DELIVER_JOB, { deliveryId: delivery.id }, {
            queue: "webhooks", maxAttempts: config.WEBHOOKS.MAX_ATTEMPTS, idempotencyKey: `webhook-delivery:${delivery.id}`,
        });
        return delivery;
    }
}

/** The events this process listens to now (to subscribe again when WEBHOOKS.EVENTS changes). */
let subscribedEvents: string[] = [];
const SUBSCRIBER_NAME = "webhooks:dispatch";

/**
 * Subscribes the dispatcher to every event of WEBHOOKS.EVENTS (sync: publish() returns once the
 * deliveries are written), and again after each configuration change. Safe to call more than once.
 */
export function subscribeWebhookDispatcher(dispatcher: WebhookDispatcher = new WebhookDispatcher(),
                                           bus: Pick<EventBus<TenshiEventMap>, "on" | "off"> = eventBus): void {
    const sync = () => {
        for (const event of subscribedEvents) bus.off(event as keyof TenshiEventMap, SUBSCRIBER_NAME);
        subscribedEvents = [...ConfigManager.getInstance().getConfig().WEBHOOKS.EVENTS];
        for (const event of subscribedEvents) {
            bus.on(event as keyof TenshiEventMap, async (payload: unknown) => { await dispatcher.dispatch(event, payload); }, { name: SUBSCRIBER_NAME });
        }
    };
    sync();
    bus.on("config.changed", (change) => {
        if (change.changed.some(key => key === "WEBHOOKS" || key.startsWith("WEBHOOKS."))) sync();
    }, { name: "webhooks:follow-config" });
}
