import ConfigManager from "tenshi/config/ConfigManager";
import { ListQuery } from "tenshi/generics/ListQuery";
import { WebhookEndpoint } from "tenshi/entity/WebhookEndpoint";
import { WebhookDelivery } from "tenshi/entity/WebhookDelivery";
import { Language } from "tenshi/i18n/Languages";
import { randomToken } from "tenshi/security/randomTokens";
import { SecretBox } from "tenshi/security/SecretBox";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { TenantRequiredError, currentOrganizationId } from "tenshi/tenancy/TenantContext";
import { WebhookEndpointRepository, WebhookSpace } from "tenshi/webhooks/WebhookEndpointRepository";
import { LastDelivery, WebhookDeliveryRepository } from "tenshi/webhooks/WebhookDeliveryRepository";
import { WebhookDispatcher, WEBHOOK_PING_EVENT, buildEnvelope, newEventId } from "tenshi/webhooks/WebhookDispatcher";
import { endpointSecretContextOf } from "tenshi/webhooks/WebhookDeliveryJob";
import { WebhookAccessState, webhookStateOf } from "tenshi/webhooks/WebhookAccess";
import { WebhookCatalogEntry, WebhookCatalogGroup, isWebhookEventAvailable, webhookCatalog, webhookEventDefinition } from "tenshi/webhooks/WebhookCatalog";
import { assertDeliverableUrl, DnsLookup, WebhookUrlError, WebhookUrlProblem } from "tenshi/webhooks/SsrfGuard";
import { RuleError } from "@TenshiJS/errors/RuleError";

/*
    What the routes of the webhooks do (tenshi/builtin/webhooks): the destinations ("endpoints") of a space, their secret, a test,
    the log of deliveries and a re-delivery.

    Phase 4, whose destinations (WebhookSpace):
      - with companies, the ones of the active company: its owner and admins manage them (webhook.manage) and they receive only the
        events of that company;
      - the super admin, with no company chosen (or ?space=platform): the ones of the platform, which receive the events of every
        company;
      - without companies, each person has their own, which receive only the events about them.
    A destination of another space answers 404 (never says it exists).

    Rules:
      - the URL passes the SSRF guard when it is saved (and again at each delivery);
      - the events must be in WEBHOOKS.EVENTS, or ["*"] for all of them;
      - at most WEBHOOKS.MAX_ENDPOINTS_PER_ORGANIZATION per company, WEBHOOKS.MAX_ENDPOINTS_PER_USER per person (and for the platform);
      - the secret is created here ("whsec_" + 256 random bits), stored encrypted with WEBHOOKS.ENCRYPTION_KEY and answered only once
        (create and rotate);
      - when the plans decide (WebhookAccess.ts) and the plan does not include the webhooks: creating, resuming, testing and sending
        again answer "not_in_plan"; reading, pausing and deleting still work.
*/

/** Who asks. */
export interface WebhookViewer {
    userId: string;
    /** The super admin */
    isAdmin: boolean;
    /** The super admin asks for the destinations of the platform while a company is active (?space=platform) */
    platform?: boolean;
}

export type WebhookErrorCode = "not_found" | "invalid_url" | "invalid_events" | "invalid_request" | "limit_reached" | "not_configured"
    | "not_in_plan" | "paused" | "forbidden";

export class WebhookError extends RuleError<WebhookErrorCode> {
    /** invalid_url: what is wrong with the address (data.problem), so the screen says it in words */
    public problem?: WebhookUrlProblem;
}

/** What a client may change. */
export interface EndpointInput {
    url?: unknown;
    events?: unknown;
    description?: unknown;
    is_active?: unknown;
}

/** What GET /webhooks/events answers. */
export interface WebhookEventsAnswer {
    /** Whose destinations the screen shows: "organization", "platform" or "personal" */
    space: WebhookSpace["kind"];
    state: WebhookAccessState;
    limits: { max_endpoints: number; used: number; pause_after_failures: number; max_attempts: number };
    groups: WebhookCatalogGroup[];
    events: WebhookCatalogEntry[];
}

export class WebhookService {
    constructor(private readonly endpoints: WebhookEndpointRepository = new WebhookEndpointRepository(),
                private readonly deliveries: WebhookDeliveryRepository = new WebhookDeliveryRepository(),
                private readonly dispatcher: WebhookDispatcher = new WebhookDispatcher(endpoints, deliveries),
                private readonly lookup?: DnsLookup) {}

    private settings() {
        return ConfigManager.getInstance().getConfig().WEBHOOKS;
    }

    /** The events a destination can subscribe to now: the ones of WEBHOOKS.EVENTS that can happen here (their module is on). */
    availableEvents(): string[] {
        return this.settings().EVENTS.filter(event => isWebhookEventAvailable(webhookEventDefinition(event)));
    }

    /** Whose destinations [viewer] works with (see the header). */
    spaceOf(viewer: WebhookViewer): WebhookSpace {
        if (viewer.platform === true && !viewer.isAdmin) {
            throw new WebhookError("forbidden", "Only the super admin manages the webhooks of the platform");
        }
        if (viewer.platform === true) return { kind: "platform" };
        if (isMultiTenant()) {
            const organizationId = currentOrganizationId();
            if (organizationId !== null) return { kind: "organization", organizationId };
            if (viewer.isAdmin) return { kind: "platform" };
            throw new TenantRequiredError("WebhookEndpoint");
        }
        return viewer.isAdmin ? { kind: "platform" } : { kind: "personal", userId: viewer.userId };
    }

    private maxEndpoints(space: WebhookSpace): number {
        const settings = this.settings();
        return space.kind === "organization" ? settings.MAX_ENDPOINTS_PER_ORGANIZATION : settings.MAX_ENDPOINTS_PER_USER;
    }

    /** GET /webhooks/events: the catalog in [language], whose destinations they are, whether the plan includes them and the limits. */
    async catalog(viewer: WebhookViewer, language: Language): Promise<WebhookEventsAnswer> {
        const space = this.spaceOf(viewer);
        const { groups, events } = webhookCatalog(this.availableEvents(), language);
        return {
            space: space.kind, state: await webhookStateOf(space),
            limits: {
                max_endpoints: this.maxEndpoints(space), used: await this.endpoints.countInSpace(space),
                pause_after_failures: this.settings().PAUSE_AFTER_FAILURES, max_attempts: this.settings().MAX_ATTEMPTS,
            },
            groups, events,
        };
    }

    async list(viewer: WebhookViewer, page: number, size: number, list: ListQuery | null = null) {
        return this.endpoints.listEndpoints(this.spaceOf(viewer), page, size, list);
    }

    /** The endpoint [id] when it is of the space of the viewer, or WebhookError("not_found"). */
    async get(viewer: WebhookViewer, id: number): Promise<WebhookEndpoint> {
        const endpoint = await this.endpoints.findInSpace(id, this.spaceOf(viewer));
        if (!endpoint) throw new WebhookError("not_found", "The webhook endpoint does not exist");
        return endpoint;
    }

    private async assertInPlan(space: WebhookSpace): Promise<void> {
        if (await webhookStateOf(space) !== "on") {
            throw new WebhookError("not_in_plan", "The plan does not include webhooks: change the plan to use them");
        }
    }

    async create(viewer: WebhookViewer, input: EndpointInput): Promise<{ endpoint: WebhookEndpoint; secret: string }> {
        const space = this.spaceOf(viewer);
        await this.assertInPlan(space);
        const url = await this.checkUrl(input.url);
        const events = this.checkEvents(input.events);
        const max = this.maxEndpoints(space);
        if (await this.endpoints.countInSpace(space) >= max) {
            const setting = space.kind === "organization" ? "WEBHOOKS.MAX_ENDPOINTS_PER_ORGANIZATION" : "WEBHOOKS.MAX_ENDPOINTS_PER_USER";
            throw new WebhookError("limit_reached", `There can be at most ${max} webhook endpoints here (${setting})`);
        }
        const secret = newSecret();
        const now = new Date();
        const row: Partial<WebhookEndpoint> = {
            user_id: viewer.userId, organization_id: space.kind === "organization" ? space.organizationId : null,
            url, events: JSON.stringify(events), description: this.checkDescription(input.description),
            is_active: input.is_active === undefined ? true : input.is_active === true, off_reason: null, consecutive_failures: 0, failing_since: null,
            created_date: now, updated_date: now,
        };
        row.secret_encrypted = this.encrypt(secret, row);
        return { endpoint: await this.endpoints.saveEndpoint(row), secret };
    }

    async update(viewer: WebhookViewer, id: number, input: EndpointInput): Promise<WebhookEndpoint> {
        const endpoint = await this.get(viewer, id);
        if (input.url !== undefined) {
            const url = await this.checkUrl(input.url);
            // Another address: the failures of the old one do not count
            if (url !== endpoint.url) Object.assign(endpoint, { consecutive_failures: 0, failing_since: null });
            endpoint.url = url;
        }
        if (input.events !== undefined) endpoint.events = JSON.stringify(this.checkEvents(input.events));
        if (input.description !== undefined) endpoint.description = this.checkDescription(input.description);
        if (input.is_active !== undefined) {
            if (typeof input.is_active !== "boolean") throw new WebhookError("invalid_request", "is_active must be true or false");
            if (input.is_active && !endpoint.is_active) {
                await this.assertInPlan(this.spaceOf(viewer));
                // Resumed: it starts again with a clean slate
                Object.assign(endpoint, { off_reason: null, consecutive_failures: 0, failing_since: null });
            }
            // Paused by a person: not "by itself"
            if (!input.is_active) endpoint.off_reason = null;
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
        endpoint.secret_encrypted = this.encrypt(secret, endpoint);
        endpoint.updated_date = new Date();
        return { endpoint: await this.endpoints.saveEndpoint(endpoint), secret };
    }

    /**
     * A test event to the endpoint (through the queue, like a real one), even while it is paused: it is how a person checks that the
     * address works before resuming it. One attempt only, so the screen can say at once whether it arrived.
     */
    async ping(viewer: WebhookViewer, id: number): Promise<WebhookDelivery> {
        const endpoint = await this.get(viewer, id);
        await this.assertInPlan(this.spaceOf(viewer));
        const eventId = newEventId();
        const body = buildEnvelope(eventId, WEBHOOK_PING_EVENT, { endpointId: endpoint.id, message: "This is a test delivery of Tenshi" });
        return this.dispatcher.queueDelivery(endpoint.id, WEBHOOK_PING_EVENT, eventId, body, 1);
    }

    /** How the newest delivery of each endpoint went: a destination that nobody tested never reads as one that works. */
    async lastDeliveries(endpoints: ReadonlyArray<Pick<WebhookEndpoint, "id">>): Promise<Map<number, LastDelivery>> {
        const rows = await this.deliveries.lastOf(endpoints.map(endpoint => endpoint.id));
        return new Map(rows.map(row => [Number(row.endpoint_id), row]));
    }

    async listDeliveries(viewer: WebhookViewer, endpointId: number, page: number, size: number) {
        const endpoint = await this.get(viewer, endpointId);
        return this.deliveries.listForEndpoint(endpoint.id, page, size);
    }

    /** One delivery of a destination of the viewer (the screen asks it again until a test ends). */
    async getDelivery(viewer: WebhookViewer, deliveryId: number): Promise<WebhookDelivery> {
        const delivery = await this.deliveries.findDelivery(deliveryId);
        if (!delivery) throw new WebhookError("not_found", "The webhook delivery does not exist");
        await this.get(viewer, delivery.endpoint_id);
        return delivery;
    }

    /** Sends a delivery again: a new delivery with the same body and event id (the receiver can skip repeats). */
    async redeliver(viewer: WebhookViewer, deliveryId: number): Promise<WebhookDelivery> {
        const original = await this.getDelivery(viewer, deliveryId);
        const endpoint = await this.get(viewer, original.endpoint_id);
        await this.assertInPlan(this.spaceOf(viewer));
        if (!endpoint.is_active && original.event !== WEBHOOK_PING_EVENT) {
            throw new WebhookError("paused", "The webhook endpoint is paused: resume it first");
        }
        return this.dispatcher.queueDelivery(endpoint.id, original.event, original.event_id, original.payload,
            original.event === WEBHOOK_PING_EVENT ? 1 : undefined);
    }

    private encrypt(secret: string, endpoint: Pick<WebhookEndpoint, "user_id" | "organization_id"> | Partial<WebhookEndpoint>): string {
        const key = this.settings().ENCRYPTION_KEY;
        if (String(key ?? "").trim() === "") {
            throw new WebhookError("not_configured", "Webhooks need WEBHOOKS.ENCRYPTION_KEY (TENSHI_WEBHOOKS_ENCRYPTION_KEY) to keep the secrets");
        }
        return new SecretBox(key).encrypt(Buffer.from(secret, "utf8"),
            endpointSecretContextOf({ user_id: String(endpoint.user_id), organization_id: endpoint.organization_id ?? null }));
    }

    private async checkUrl(url: unknown): Promise<string> {
        try {
            return (await assertDeliverableUrl(url, this.settings(), this.lookup)).toString();
        } catch (error) {
            if (error instanceof WebhookUrlError) throw Object.assign(new WebhookError("invalid_url", error.message), { problem: error.problem });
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
