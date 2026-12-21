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
import { WebhookAccessState, webhookStateOf } from "tenshi/webhooks/WebhookAccess";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";

/*
    From an event of the bus to the webhooks of the endpoints that want it.

        eventBus.publish("payment.succeeded", {...})
          -> for each active endpoint subscribed to it (or to "*") that may receive it:
               a row in webhook_deliveries + a job "webhook.deliver" (the worker sends it, with retries)

    Which events: WEBHOOKS.EVENTS (re-read when the configuration changes). Whose events (phase 4):
      - an endpoint of a company (organization_id) gets only the events of that company (payload.organizationId): nothing of one
        company ever reaches another one. An event without organizationId never reaches a company;
      - an endpoint of the super admin (SERVER.SUPER_ADMIN_ROLE) without a company gets every event, of every company;
      - any other endpoint (a SaaS without companies) only the events about its owner (payload.userId).
    A company (or a person) whose plan does not include the webhooks (WebhookAccess.ts) gets nothing.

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

const present = (value: unknown): boolean => value !== undefined && value !== null && String(value) !== "";

/** Whether [endpoint] (created by someone of role [ownerRole]) receives an event that carries [payload]. */
export function endpointMayReceive(endpoint: Pick<WebhookEndpoint, "user_id" | "organization_id">, ownerRole: string | null,
                                   payload: { userId?: unknown; organizationId?: unknown } | null | undefined): boolean {
    if (present(endpoint.organization_id)) {
        return present(payload?.organizationId) && String(payload!.organizationId) === String(endpoint.organization_id);
    }
    if (isSuperAdminRole(ownerRole)) return true;
    return present(payload?.userId) && String(payload!.userId) === String(endpoint.user_id);
}

export class WebhookDispatcher {
    constructor(private readonly endpoints: WebhookEndpointRepository = new WebhookEndpointRepository(),
                private readonly deliveries: WebhookDeliveryRepository = new WebhookDeliveryRepository()) {}

    /** Creates the deliveries of one event and puts them in the queue. Answers how many. */
    async dispatch(event: string, payload: any): Promise<number> {
        const config = ConfigManager.getInstance().getConfig();
        if (!isModuleActive("webhooks") || !config.WEBHOOKS.EVENTS.includes(event)) return 0;
        const candidates = (await this.endpoints.activeForEvent(event))
            .filter(({ endpoint, ownerRole }) => endpointMayReceive(endpoint, ownerRole, payload));
        // The plan of each company (or person) once per event
        const states = new Map<string, WebhookAccessState>();
        const targets: WebhookEndpoint[] = [];
        for (const { endpoint, ownerRole } of candidates) {
            const organizationId = present(endpoint.organization_id) ? String(endpoint.organization_id) : null;
            if (organizationId === null && isSuperAdminRole(ownerRole)) {
                targets.push(endpoint);
                continue;
            }
            const key = organizationId !== null ? `org:${organizationId}` : `user:${endpoint.user_id}`;
            if (!states.has(key)) {
                states.set(key, await webhookStateOf(organizationId !== null ? { kind: "organization", organizationId } : { kind: "personal", userId: endpoint.user_id }));
            }
            if (states.get(key) === "on") targets.push(endpoint);
        }
        if (targets.length === 0) return 0;

        const eventId = newEventId();
        const body = buildEnvelope(eventId, event, payload);
        for (const endpoint of targets) {
            await this.queueDelivery(endpoint.id, event, eventId, body);
        }
        return targets.length;
    }

    /** One delivery of [body] to one endpoint, and its job ([maxAttempts]: WEBHOOKS.MAX_ATTEMPTS unless given; a test makes one). */
    async queueDelivery(endpointId: number, event: string, eventId: string, body: string, maxAttempts?: number): Promise<WebhookDelivery> {
        const config = ConfigManager.getInstance().getConfig();
        const delivery = await this.deliveries.createDelivery({ endpoint_id: endpointId, event, event_id: eventId, payload: body });
        await jobQueue.enqueue(WEBHOOK_DELIVER_JOB, { deliveryId: delivery.id }, {
            queue: "webhooks", maxAttempts: maxAttempts ?? config.WEBHOOKS.MAX_ATTEMPTS, idempotencyKey: `webhook-delivery:${delivery.id}`,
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
