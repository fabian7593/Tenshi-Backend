import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstFunctions, ConstHTTPRequest } from "@TenshiJS/consts/Const";
import { WebhookEndpoint } from "@TenshiJS/entity/WebhookEndpoint";
import { idParam, listQueryOf, pageOf, paginationOf } from "@TenshiJS/helpers/RequestParams";
import { WEBHOOK_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { WebhookService, WebhookViewer } from "@TenshiJS/webhooks/WebhookService";
import { WEBHOOK_RULES } from "@TenshiJS/builtin/webhooks/utils/WebhookErrorRules";
import { deliveryToResponse, endpointToResponse } from "@TenshiJS/builtin/webhooks/dtos/WebhookDTO";

/** Message keys (tenshi/data/json/messages.json). */
export const WEBHOOK_MESSAGES = Object.freeze({
    CREATED: "WEBHOOK_CREATED",
    DELETED: "WEBHOOK_DELETED",
    PING_QUEUED: "WEBHOOK_PING_QUEUED",
    SECRET_ROTATED: "WEBHOOK_SECRET_ROTATED",
    REDELIVERY_QUEUED: "WEBHOOK_REDELIVERY_QUEUED",
    NOT_FOUND: "WEBHOOK_NOT_FOUND",
});

/*
    The routes of the outgoing webhooks (see WebhookRoutes.ts). Whose destinations: the ones of the active company, of the platform
    (the super admin) or of the person (see WebhookService). A destination of another space answers 404 (never says it exists).
*/
export default class WebhookController extends ActionController {

    constructor(private readonly webhooks: WebhookService = new WebhookService()) {
        super(WebhookEndpoint);
    }

    /** GET /webhooks/events: the catalog in the language of the request */
    async events(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ viewer, httpExec }) =>
            httpExec.successAction(await this.webhooks.catalog(this.viewerOf(reqHandler, viewer), this.textLanguage(reqHandler)), ConstHTTPRequest.GET_ALL_SUCCESS));
    }

    /** GET /webhooks/endpoints?page=&size= */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ viewer, httpExec }) => {
            const { page, size } = pageOf(reqHandler.getRequest());
            const { rows, total } = await this.webhooks.list(this.viewerOf(reqHandler, viewer), page, size,
                listQueryOf(reqHandler.getRequest(), WEBHOOK_LIST));
            const last = await this.webhooks.lastDeliveries(rows);
            return httpExec.successAction(rows.map((row: WebhookEndpoint) => endpointToResponse(row, last.get(row.id) ?? null)), ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        });
    }

    /** POST /webhooks/endpoints { url, events, description? } -> the endpoint and its secret (shown once) */
    async create(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ viewer, httpExec }) => {
            const { endpoint, secret } = await this.webhooks.create(this.viewerOf(reqHandler, viewer), reqHandler.getRequest().body ?? {});
            return httpExec.successAction({ ...endpointToResponse(endpoint), secret }, WEBHOOK_MESSAGES.CREATED);
        });
    }

    /** GET /webhooks/endpoints/:id */
    async getOne(reqHandler: RequestHandler): Promise<any> {
        return this.withId(reqHandler, ConstFunctions.GET_BY_ID, async (id, { viewer, httpExec }) =>
            httpExec.successAction(await this.withLast(await this.webhooks.get(this.viewerOf(reqHandler, viewer), id)), ConstHTTPRequest.GET_BY_ID_SUCCESS));
    }

    /** PUT /webhooks/endpoints/:id { url?, events?, description?, is_active? } */
    async update(reqHandler: RequestHandler): Promise<any> {
        return this.withId(reqHandler, ConstFunctions.UPDATE, async (id, { viewer, httpExec }) =>
            httpExec.successAction(await this.withLast(await this.webhooks.update(this.viewerOf(reqHandler, viewer), id, reqHandler.getRequest().body ?? {})),
                ConstHTTPRequest.UPDATE_SUCCESS));
    }

    /** DELETE /webhooks/endpoints/:id (its deliveries go too) */
    async remove(reqHandler: RequestHandler): Promise<any> {
        return this.withId(reqHandler, ConstFunctions.DELETE, async (id, { viewer, httpExec }) => {
            await this.webhooks.remove(this.viewerOf(reqHandler, viewer), id);
            return httpExec.successAction({ id }, WEBHOOK_MESSAGES.DELETED);
        });
    }

    /** POST /webhooks/endpoints/:id/rotate_secret -> the new secret (shown once) */
    async rotateSecret(reqHandler: RequestHandler): Promise<any> {
        return this.withId(reqHandler, ConstFunctions.UPDATE, async (id, { viewer, httpExec }) => {
            const { endpoint, secret } = await this.webhooks.rotateSecret(this.viewerOf(reqHandler, viewer), id);
            return httpExec.successAction({ ...endpointToResponse(endpoint), secret }, WEBHOOK_MESSAGES.SECRET_ROTATED);
        });
    }

    /** POST /webhooks/endpoints/:id/ping -> the delivery of a test event (sent by the queue) */
    async ping(reqHandler: RequestHandler): Promise<any> {
        return this.withId(reqHandler, ConstFunctions.CREATE, async (id, { viewer, httpExec }) =>
            httpExec.successAction(deliveryToResponse(await this.webhooks.ping(this.viewerOf(reqHandler, viewer), id)), WEBHOOK_MESSAGES.PING_QUEUED));
    }

    /** GET /webhooks/endpoints/:id/deliveries?page=&size= */
    async deliveries(reqHandler: RequestHandler): Promise<any> {
        return this.withId(reqHandler, ConstFunctions.GET_ALL, async (id, { viewer, httpExec }) => {
            const { page, size } = pageOf(reqHandler.getRequest());
            const { rows, total } = await this.webhooks.listDeliveries(this.viewerOf(reqHandler, viewer), id, page, size);
            return httpExec.successAction(rows.map(deliveryToResponse), ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        });
    }

    /** POST /webhooks/deliveries/:id/redeliver -> a new delivery with the same body */
    async redeliver(reqHandler: RequestHandler): Promise<any> {
        return this.withId(reqHandler, ConstFunctions.UPDATE, async (id, { viewer, httpExec }) =>
            httpExec.successAction(deliveryToResponse(await this.webhooks.redeliver(this.viewerOf(reqHandler, viewer), id)), WEBHOOK_MESSAGES.REDELIVERY_QUEUED));
    }

    /** GET /webhooks/deliveries/:id */
    async getDelivery(reqHandler: RequestHandler): Promise<any> {
        return this.withId(reqHandler, ConstFunctions.GET_BY_ID, async (id, { viewer, httpExec }) =>
            httpExec.successAction(deliveryToResponse(await this.webhooks.getDelivery(this.viewerOf(reqHandler, viewer), id)), ConstHTTPRequest.GET_BY_ID_SUCCESS));
    }

    private async withLast(endpoint: WebhookEndpoint): Promise<Record<string, unknown>> {
        return endpointToResponse(endpoint, (await this.webhooks.lastDeliveries([endpoint])).get(endpoint.id) ?? null);
    }

    /** Who asks, and whether the super admin asks for the destinations of the platform (?space=platform). */
    private viewerOf(reqHandler: RequestHandler, viewer: { userId: string; isAdmin: boolean }): WebhookViewer {
        return { userId: viewer.userId, isAdmin: viewer.isAdmin, platform: reqHandler.getRequest().query?.space === "platform" };
    }

    /** run() with the :id of the path (400 when it is not a positive number). */
    private withId(reqHandler: RequestHandler, action: string, work: (id: number, context: any) => Promise<unknown>) {
        return this.run(reqHandler, action, async (context) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return context.httpExec.paramsError();
            return work(id, context);
        });
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        return this.answerRules(reqHandler, error, WEBHOOK_RULES);
    }
}
