import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import WebhookController from "@TenshiJS/builtin/webhooks/controllers/WebhookController";
import { WEBHOOK_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { WEBHOOK_MANAGE_PERMISSION } from "@TenshiJS/builtin/webhooks/utils/WebhookPermissions";

/**
 * Outgoing webhooks (MODULES.webhooks is read on every request: off = 404 with a message). Every route needs webhook.manage.
 * Phase 4: with companies, the destinations of the active company (its owner and admins); the super admin with no company (or with
 * ?space=platform) works with the ones of the platform; without companies, each person with their own.
 *
 *   GET    /webhooks/events                          the catalog: events, groups, plan and limits
 *   GET    /webhooks/endpoints                       the destinations
 *   POST   /webhooks/endpoints   { url, events, description? }  -> with its secret (once)
 *   GET    /webhooks/endpoints/:id
 *   PUT    /webhooks/endpoints/:id { url?, events?, description?, is_active? }   (is_active: pause and resume)
 *   DELETE /webhooks/endpoints/:id
 *   POST   /webhooks/endpoints/:id/rotate_secret     a new secret (once)
 *   POST   /webhooks/endpoints/:id/ping              a test delivery (one attempt)
 *   GET    /webhooks/endpoints/:id/deliveries        the log of deliveries
 *   GET    /webhooks/deliveries/:id                  one delivery (the screen asks it until a test ends)
 *   POST   /webhooks/deliveries/:id/redeliver        send a delivery again
 */
class WebhookRoutes extends GenericRoutes {
    constructor() {
        super(new WebhookController(), "/webhooks");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).requirePermission(WEBHOOK_MANAGE_PERMISSION).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as WebhookController;

        this.router.get(`${base}/events`, (req: Request, res: Response) => controller().events(this.handler(req, res, "webhookEvents")));
        this.router.get(`${base}/endpoints`, (req: Request, res: Response) => controller().list(this.handler(req, res, "listWebhookEndpoints")));
        this.router.post(`${base}/endpoints`, (req: Request, res: Response) => controller().create(this.handler(req, res, "createWebhookEndpoint")));
        this.router.get(`${base}/endpoints/:id`, (req: Request, res: Response) => controller().getOne(this.handler(req, res, "getWebhookEndpoint")));
        this.router.put(`${base}/endpoints/:id`, (req: Request, res: Response) => controller().update(this.handler(req, res, "updateWebhookEndpoint")));
        this.router.delete(`${base}/endpoints/:id`, (req: Request, res: Response) => controller().remove(this.handler(req, res, "deleteWebhookEndpoint")));
        this.router.post(`${base}/endpoints/:id/rotate_secret`, (req: Request, res: Response) =>
            controller().rotateSecret(this.handler(req, res, "rotateWebhookSecret")));
        this.router.post(`${base}/endpoints/:id/ping`, (req: Request, res: Response) => controller().ping(this.handler(req, res, "pingWebhookEndpoint")));
        this.router.get(`${base}/endpoints/:id/deliveries`, (req: Request, res: Response) =>
            controller().deliveries(this.handler(req, res, "listWebhookDeliveries")));
        this.router.get(`${base}/deliveries/:id`, (req: Request, res: Response) => controller().getDelivery(this.handler(req, res, "getWebhookDelivery")));
        this.router.post(`${base}/deliveries/:id/redeliver`, (req: Request, res: Response) =>
            controller().redeliver(this.handler(req, res, "redeliverWebhook")));

        // Every route takes ?space=platform: the super admin works with the destinations of the platform while a company is active
        const query = { space: { type: "string", enum: ["platform"], description: "platform: the destinations of the platform (only the super admin)" } };
        const endpointSchema = {
            type: "object",
            required: ["id", "url", "events", "is_active", "state"],
            properties: {
                id: { type: "integer" },
                user_id: { type: "string", description: "Who created it" },
                organization_id: { type: ["string", "null"], description: "The company it belongs to (null: the platform, or a person without companies)" },
                url: { type: "string" },
                description: { type: ["string", "null"] },
                events: { type: "array", items: { type: "string" } },
                is_active: { type: "boolean" },
                state: { type: "string", enum: ["working", "failing", "paused", "paused_by_itself"], description: "What the screens show" },
                off_reason: { type: ["string", "null"], description: "failures: Tenshi paused it after WEBHOOKS.PAUSE_AFTER_FAILURES failures in a row" },
                consecutive_failures: { type: "integer" },
                failing_since: { type: ["string", "null"], format: "date-time" },
                last_delivery: {
                    type: ["object", "null"], description: "How the newest delivery went (null: nothing was sent lately). A test counts here, never for state",
                    properties: { arrived: { type: "boolean" }, is_test: { type: "boolean" }, date: { type: "string", format: "date-time" } },
                },
                created_date: { type: "string", format: "date-time" },
                updated_date: { type: "string", format: "date-time" },
            },
        };
        const withSecret = { ...endpointSchema, required: [...endpointSchema.required, "secret"],
                             properties: { ...endpointSchema.properties, secret: { type: "string", description: "The signing secret: shown only in this answer" } } };
        const deliverySchema = {
            type: "object",
            required: ["id", "endpoint_id", "event", "event_id", "status", "attempts"],
            properties: {
                id: { type: "integer" },
                endpoint_id: { type: "integer" },
                event: { type: "string" },
                event_id: { type: "string" },
                status: { type: "string", enum: ["pending", "retrying", "succeeded", "failed", "canceled"] },
                reason: { type: ["string", "null"], enum: ["answered_error", "blocked", "timeout", "not_found", "refused", "unreachable", "canceled", null],
                          description: "Why it did not arrive, as a stable code the screen says in words" },
                attempts: { type: "integer" },
                response_code: { type: ["integer", "null"] },
                duration_ms: { type: ["integer", "null"] },
                response_body: { type: ["string", "null"] },
                last_error: { type: ["string", "null"] },
                payload: {},
                created_date: { type: "string", format: "date-time" },
                delivered_at: { type: ["string", "null"], format: "date-time" },
            },
        };
        const textsSchema = { type: "object", additionalProperties: { type: "object", properties: { title: { type: "string" }, description: { type: "string" } } } };
        const catalogSchema = {
            type: "object",
            required: ["space", "state", "limits", "groups", "events"],
            properties: {
                space: { type: "string", enum: ["organization", "platform", "personal"] },
                state: { type: "string", enum: ["on", "not_in_plan"], description: "not_in_plan: the plan does not include the feature \"webhooks\"" },
                limits: { type: "object", properties: { max_endpoints: { type: "integer" }, used: { type: "integer" }, pause_after_failures: { type: "integer" },
                    max_attempts: { type: "integer", description: "How many times a delivery that does not arrive is tried (WEBHOOKS.MAX_ATTEMPTS)" } } },
                groups: { type: "array", items: { type: "object", properties: { key: { type: "string" }, name: { type: "string" }, names: { type: "object", additionalProperties: { type: "string" } } } } },
                events: {
                    type: "array",
                    items: {
                        type: "object",
                        required: ["name", "group", "version", "title", "description", "example"],
                        properties: {
                            name: { type: "string" }, group: { type: "string" }, version: { type: "integer" },
                            title: { type: "string" }, description: { type: "string" }, texts: textsSchema,
                            example: { type: "object", description: "The body a destination receives: { id, type, created_at, data }" },
                        },
                    },
                },
            },
        };
        const endpointExample = {
            id: 7, user_id: "2a7d9c1e-8b3f-4e6a-b5d4-c3b2a1f0e9d8", organization_id: "6f1c2b8e-3d4a-4f5b-9c7d-1e2f3a4b5c6d",
            url: "https://hooks.zapier.com/hooks/catch/123/abc/", description: "Orders spreadsheet", events: ["payment.succeeded"],
            is_active: true, state: "working", off_reason: null, consecutive_failures: 0, failing_since: null,
            last_delivery: { arrived: true, is_test: false, date: "2026-12-20T15:10:00.000Z" }, created_date: "2026-12-20T15:04:05.000Z", updated_date: "2026-12-20T15:04:05.000Z",
        };
        const deliveryExample = {
            id: 311, endpoint_id: 7, event: "payment.succeeded", event_id: "evt_3kq7Xh2nB9vLmP4tR8wZcY1d", status: "succeeded", reason: null, attempts: 1,
            response_code: 200, duration_ms: 182, response_body: "ok", last_error: null,
            payload: { id: "evt_3kq7Xh2nB9vLmP4tR8wZcY1d", type: "payment.succeeded", created_at: "2026-12-20T15:04:05.000Z", data: { paymentId: 1042 } },
            created_date: "2026-12-20T15:04:05.000Z", delivered_at: "2026-12-20T15:04:05.000Z",
        };

        this.describe("get", `${base}/events`, {
            summary: "The events a destination can receive, with their texts and examples; whose destinations, whether the plan includes them and the limits",
            query, response: catalogSchema,
        });
        this.describe("get", `${base}/endpoints`, { summary: "The webhook destinations", paged: true, list: WEBHOOK_LIST, query,
                                                     response: { type: "array", items: endpointSchema }, responseExample: [endpointExample] });

        // The body of an endpoint: url and events when it is made, every field optional when it is edited (WebhookService checks them)
        const fields = {
            url: { type: "string", format: "uri", description: "Where the events are sent: https in production, never a private address (the SSRF guard refuses it)" },
            events: { type: "array", minItems: 1, items: { type: "string" }, description: "Event names from GET /webhooks/events, or [\"*\"] for all of them" },
            description: { type: ["string", "null"], maxLength: 250, description: "A note for people" },
            is_active: { type: "boolean", default: true, description: "false pauses the destination without deleting it; true resumes it" },
        };
        this.describe("post", `${base}/endpoints`, {
            summary: "Create a destination; the answer holds its signing secret once", body: { type: "object", required: ["url", "events"], properties: fields },
            example: { url: "https://example.com/hooks/tenshi", events: ["payment.succeeded"], description: "Billing system" }, query,
            errors: [409, 503], response: withSecret, responseExample: { ...endpointExample, secret: "whsec_…" },
        });
        this.describe("get", `${base}/endpoints/:id`, { summary: "One destination", query, response: endpointSchema, responseExample: endpointExample });
        this.describe("put", `${base}/endpoints/:id`, {
            summary: "Edit, pause or resume a destination (every field is optional)", body: { type: "object", properties: fields }, example: { is_active: false },
            query, response: endpointSchema, responseExample: { ...endpointExample, is_active: false, state: "paused" },
        });
        this.describe("delete", `${base}/endpoints/:id`, { summary: "Delete a destination and its deliveries", query });
        this.describe("post", `${base}/endpoints/:id/rotate_secret`, {
            noBody: true, summary: "A new signing secret: the old one stops working at once, and the answer holds the new one once", query,
            response: withSecret, responseExample: { ...endpointExample, secret: "whsec_…" },
        });
        this.describe("post", `${base}/endpoints/:id/ping`, {
            noBody: true, summary: "Send a test event to the destination through the queue (one attempt, even while it is paused)", query,
            response: deliverySchema, responseExample: { ...deliveryExample, event: "webhook.ping", status: "pending", attempts: 0, response_code: null, delivered_at: null },
        });
        this.describe("get", `${base}/endpoints/:id/deliveries`, { summary: "The deliveries of a destination, the newest first", paged: true, query,
                                                                   response: { type: "array", items: deliverySchema }, responseExample: [deliveryExample] });
        this.describe("get", `${base}/deliveries/:id`, { summary: "One delivery (to follow a test until it ends)", query, response: deliverySchema, responseExample: deliveryExample });
        this.describe("post", `${base}/deliveries/:id/redeliver`, {
            noBody: true, summary: "Send a delivery again with the same event id (the receiver can skip repeats)", query, errors: [409],
            response: deliverySchema, responseExample: { ...deliveryExample, id: 312, status: "pending", attempts: 0, response_code: null, delivered_at: null },
        });
    }
}

export default WebhookRoutes;
