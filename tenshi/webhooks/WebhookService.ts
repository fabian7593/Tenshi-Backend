import ConfigManager from "tenshi/config/ConfigManager";
import { ListQuery } from "tenshi/generics/ListQuery";
import { WebhookEndpoint } from "tenshi/entity/WebhookEndpoint";
import { WebhookDelivery } from "tenshi/entity/WebhookDelivery";
import { randomToken } from "tenshi/security/randomTokens";
import { SecretBox } from "tenshi/security/SecretBox";
import { WebhookEndpointRepository } from "tenshi/webhooks/WebhookEndpointRepository";
import { WebhookDeliveryRepository } from "tenshi/webhooks/WebhookDeliveryRepository";
import { WebhookDispatcher, WEBHOOK_PING_EVENT, buildEnvelope, newEventId } from "tenshi/webhooks/WebhookDispatcher";
import { endpointSecretContext } from "tenshi/webhooks/WebhookDeliveryJob";
import { assertDeliverableUrl, DnsLookup, WebhookUrlError } from "tenshi/webhooks/SsrfGuard";
import { RuleError } from "@TenshiJS/errors/RuleError";

/*
    What the routes of the webhooks do (tenshi/builtin/webhooks): the endpoints of a user (the admin sees
    and changes every endpoint), their secret, a test ping, the log of deliveries and a re-delivery.

    Rules:
      - the URL passes the SSRF guard when it is saved (and again at each delivery);
      - the events must be in WEBHOOKS.EVENTS, or ["*"] for all of them;
      - at most WEBHOOKS.MAX_ENDPOINTS_PER_USER endpoints per user;
      - the secret is created here ("whsec_" + 256 random bits), stored encrypted with
        WEBHOOKS.ENCRYPTION_KEY and answered only once (create and rotate).
*/

/** Who asks. */
export interface WebhookViewer {
    userId: string;
    isAdmin: boolean;
}

export type WebhookErrorCode = "not_found" | "invalid_url" | "invalid_events" | "invalid_request" | "limit_reached" | "not_configured";

export class WebhookError extends RuleError<WebhookErrorCode> {}

/** What a client may change. */
export interface EndpointInput {
    url?: unknown;
    events?: unknown;
    description?: unknown;
    is_active?: unknown;
}

export class WebhookService {
    constructor(private readonly endpoints: WebhookEndpointRepository = new WebhookEndpointRepository(),
                private readonly deliveries: WebhookDeliveryRepository = new WebhookDeliveryRepository(),
                private readonly dispatcher: WebhookDispatcher = new WebhookDispatcher(endpoints, deliveries),
                private readonly lookup?: DnsLookup) {}

    private settings() {
        return ConfigManager.getInstance().getConfig().WEBHOOKS;
    }

    /** The events a user can subscribe to. */
    availableEvents(): string[] {
        return [...this.settings().EVENTS];
    }

    async list(viewer: WebhookViewer, ownerFilter: string | null, page: number, size: number, list: ListQuery | null = null) {
        const userId = viewer.isAdmin ? ownerFilter : viewer.userId;
        return this.endpoints.listEndpoints(userId, page, size, list);
    }

    /** The endpoint [id] when the viewer may see it, or WebhookError("not_found") (also for another user's). */
    async get(viewer: WebhookViewer, id: number): Promise<WebhookEndpoint> {
        const endpoint = await this.endpoints.findEndpoint(id);
        if (!endpoint || (!viewer.isAdmin && endpoint.user_id !== viewer.userId)) {
            throw new WebhookError("not_found", "The webhook endpoint does not exist");
        }
        return endpoint;
    }

    async create(viewer: WebhookViewer, input: EndpointInput): Promise<{ endpoint: WebhookEndpoint; secret: string }> {
        const settings = this.settings();
        const url = await this.checkUrl(input.url);
        const events = this.checkEvents(input.events);
        if (await this.endpoints.countForUser(viewer.userId) >= settings.MAX_ENDPOINTS_PER_USER) {
            throw new WebhookError("limit_reached", `A user can have at most ${settings.MAX_ENDPOINTS_PER_USER} webhook endpoints (WEBHOOKS.MAX_ENDPOINTS_PER_USER)`);
        }
        const secret = newSecret();
        const now = new Date();
        const endpoint = await this.endpoints.saveEndpoint({
            user_id: viewer.userId, url, events: JSON.stringify(events), description: this.checkDescription(input.description),
            secret_encrypted: this.encrypt(secret, viewer.userId), is_active: input.is_active === undefined ? true : input.is_active === true,
            created_date: now, updated_date: now,
        });
        return { endpoint, secret };
    }

    async update(viewer: WebhookViewer, id: number, input: EndpointInput): Promise<WebhookEndpoint> {
        const endpoint = await this.get(viewer, id);
        if (input.url !== undefined) endpoint.url = await this.checkUrl(input.url);
        if (input.events !== undefined) endpoint.events = JSON.stringify(this.checkEvents(input.events));
        if (input.description !== undefined) endpoint.description = this.checkDescription(input.description);
        if (input.is_active !== undefined) {
            if (typeof input.is_active !== "boolean") throw new WebhookError("invalid_request", "is_active must be true or false");
            endpoint.is_active = input.is_active;
        }
        endpoint.updated_date = new Date();
        return this.endpoints.saveEndpoint(endpoint);
    }

    async remove(viewer: WebhookViewer, id: number): Promise<void> {
        const endpoint = await this.get(viewer, id);
        await this.deliveries.deleteForEndpoints([endpoint.id]);
        await this.endpoints.deleteEndpoint(endpoint.id);
    }

    /** A new secret (the old one stops working at once). Answered only here. */
    async rotateSecret(viewer: WebhookViewer, id: number): Promise<{ endpoint: WebhookEndpoint; secret: string }> {
        const endpoint = await this.get(viewer, id);
        const secret = newSecret();
        endpoint.secret_encrypted = this.encrypt(secret, endpoint.user_id);
        endpoint.updated_date = new Date();
        return { endpoint: await this.endpoints.saveEndpoint(endpoint), secret };
    }

    /** A test event to the endpoint (through the queue, like a real one). */
    async ping(viewer: WebhookViewer, id: number): Promise<WebhookDelivery> {
        const endpoint = await this.get(viewer, id);
        const eventId = newEventId();
        const body = buildEnvelope(eventId, WEBHOOK_PING_EVENT, { endpointId: endpoint.id, message: "This is a test delivery of Tenshi" });
        return this.dispatcher.queueDelivery(endpoint.id, WEBHOOK_PING_EVENT, eventId, body);
    }

    async listDeliveries(viewer: WebhookViewer, endpointId: number, page: number, size: number) {
        const endpoint = await this.get(viewer, endpointId);
        return this.deliveries.listForEndpoint(endpoint.id, page, size);
    }

    /** Sends a delivery again: a new delivery with the same body and event id (the receiver can skip repeats). */
    async redeliver(viewer: WebhookViewer, deliveryId: number): Promise<WebhookDelivery> {
        const original = await this.deliveries.findDelivery(deliveryId);
        if (!original) throw new WebhookError("not_found", "The webhook delivery does not exist");
        const endpoint = await this.get(viewer, original.endpoint_id);
        return this.dispatcher.queueDelivery(endpoint.id, original.event, original.event_id, original.payload);
    }

    private encrypt(secret: string, userId: string): string {
        const key = this.settings().ENCRYPTION_KEY;
        if (String(key ?? "").trim() === "") {
            throw new WebhookError("not_configured", "Webhooks need WEBHOOKS.ENCRYPTION_KEY (TENSHI_WEBHOOKS_ENCRYPTION_KEY) to keep the secrets");
        }
        return new SecretBox(key).encrypt(Buffer.from(secret, "utf8"), endpointSecretContext(userId));
    }

    private async checkUrl(url: unknown): Promise<string> {
        try {
            return (await assertDeliverableUrl(url, this.settings(), this.lookup)).toString();
        } catch (error) {
            if (error instanceof WebhookUrlError) throw new WebhookError("invalid_url", error.message);
            throw error;
        }
    }

    private checkEvents(events: unknown): string[] {
        const available = this.availableEvents();
        if (!Array.isArray(events) || events.length === 0 || events.some(event => typeof event !== "string")) {
            throw new WebhookError("invalid_events", `events must be a list of event names (${available.join(", ")}) or ["*"]`);
        }
        const unique = [...new Set(events as string[])];
        const unknown = unique.filter(event => event !== "*" && !available.includes(event));
        if (unknown.length > 0) {
            throw new WebhookError("invalid_events", `Unknown events: ${unknown.slice(0, 5).join(", ")}. Use ${available.join(", ")} or "*"`);
        }
        return unique.includes("*") ? ["*"] : unique;
    }

    private checkDescription(description: unknown): string | null {
        if (description === undefined || description === null || description === "") return null;
        if (typeof description !== "string" || description.length > 250) {
            throw new WebhookError("invalid_request", "description must be a text of at most 250 characters");
        }
        return description;
    }
}

/** A new signing secret: "whsec_" + 32 random bytes (base64url). */
function newSecret(): string {
    return `whsec_${randomToken(32)}`;
}
