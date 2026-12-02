import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import WebhookController from "@TenshiJS/builtin/webhooks/controllers/WebhookController";
import { WEBHOOK_LIST } from "@TenshiJS/generics/CoreListSpecs";

/** Permission module of the outgoing webhooks. */
export const WEBHOOK_MODULE = "WEBHOOK";

/**
 * Outgoing webhooks (module WEBHOOK; MODULES.webhooks is read on every request: off =
 * 404 with a message). A user works with its own endpoints; the administrator with all of them.
 *
 *   GET    /webhooks/events                          the events that can be subscribed       (GET_ALL)
 *   GET    /webhooks/endpoints?user_id=              the endpoints                           (GET_ALL)
 *   POST   /webhooks/endpoints   { url, events, description? }  -> with its secret (once)    (CREATE)
 *   GET    /webhooks/endpoints/:id                                                           (GET_BY_ID)
 *   PUT    /webhooks/endpoints/:id { url?, events?, description?, is_active? }               (UPDATE)
 *   DELETE /webhooks/endpoints/:id                                                           (DELETE)
 *   POST   /webhooks/endpoints/:id/rotate_secret     a new secret (once)                     (UPDATE)
 *   POST   /webhooks/endpoints/:id/ping              a test delivery                         (CREATE)
 *   GET    /webhooks/endpoints/:id/deliveries        the log of deliveries                   (GET_ALL)
 *   POST   /webhooks/deliveries/:id/redeliver        send a delivery again                   (UPDATE)
 */
class WebhookRoutes extends GenericRoutes {
    constructor() {
        super(new WebhookController(), "/webhooks");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).isValidateRole(WEBHOOK_MODULE).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as WebhookController;

        this.router.get(`${base}/events`, (req: Request, res: Response) => controller().events(this.handler(req, res, "webhookEvents")));
        this.router.get(`${base}/endpoints`, (req: Request, res: Response) => controller().list(this.handler(req, res, "listWebhookEndpoints")));
        this.describe("get", `${base}/endpoints`, { summary: "The webhook endpoints", list: WEBHOOK_LIST });
        this.router.post(`${base}/endpoints`, (req: Request, res: Response) => controller().create(this.handler(req, res, "createWebhookEndpoint")));
        this.router.get(`${base}/endpoints/:id`, (req: Request, res: Response) => controller().getOne(this.handler(req, res, "getWebhookEndpoint")));
        this.router.put(`${base}/endpoints/:id`, (req: Request, res: Response) => controller().update(this.handler(req, res, "updateWebhookEndpoint")));
        this.router.delete(`${base}/endpoints/:id`, (req: Request, res: Response) => controller().remove(this.handler(req, res, "deleteWebhookEndpoint")));
        this.router.post(`${base}/endpoints/:id/rotate_secret`, (req: Request, res: Response) =>
            controller().rotateSecret(this.handler(req, res, "rotateWebhookSecret")));
        this.router.post(`${base}/endpoints/:id/ping`, (req: Request, res: Response) => controller().ping(this.handler(req, res, "pingWebhookEndpoint")));
        this.router.get(`${base}/endpoints/:id/deliveries`, (req: Request, res: Response) =>
            controller().deliveries(this.handler(req, res, "listWebhookDeliveries")));
        this.router.post(`${base}/deliveries/:id/redeliver`, (req: Request, res: Response) =>
            controller().redeliver(this.handler(req, res, "redeliverWebhook")));
    }
}

export default WebhookRoutes;
