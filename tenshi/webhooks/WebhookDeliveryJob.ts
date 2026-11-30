import ConfigManager from "tenshi/config/ConfigManager";
import { JobContext } from "tenshi/queue/JobQueue";
import { PermanentJobError } from "tenshi/queue/JobErrors";
import { SecretBox } from "tenshi/security/SecretBox";
import { WebhookEndpointRepository } from "tenshi/webhooks/WebhookEndpointRepository";
import { WebhookDeliveryRepository } from "tenshi/webhooks/WebhookDeliveryRepository";
import { WEBHOOK_SIGNATURE_HEADER, signWebhook } from "tenshi/webhooks/WebhookSignature";
import { guardedLookup, parseWebhookUrl } from "tenshi/webhooks/SsrfGuard";
import { sendWebhook, WebhookSendRequest, WebhookSendResult } from "tenshi/webhooks/WebhookSender";

/*
    The work of one job "webhook.deliver": send one delivery, write how it went, and throw when it
    failed so the queue tries again later (backoff). After the last attempt the delivery is "failed"
    (the job is "dead"); the owner can send it again with POST /webhooks/deliveries/:id/redeliver.

    An endpoint that was deleted or turned off cancels its pending deliveries. A URL refused by the
    SSRF guard is not retried: it will be refused again.
*/

/** The encryption context of the secret of an endpoint (SecretBox): it binds the value to its owner. */
export function endpointSecretContext(userId: string): string {
    return `webhook_endpoint:${userId}`;
}

export class WebhookDeliveryJob {
    constructor(private readonly endpoints: WebhookEndpointRepository = new WebhookEndpointRepository(),
                private readonly deliveries: WebhookDeliveryRepository = new WebhookDeliveryRepository(),
                private readonly send: (request: WebhookSendRequest) => Promise<WebhookSendResult> = sendWebhook) {}

    async run(payload: { deliveryId: number }, context: JobContext): Promise<void> {
        const settings = ConfigManager.getInstance().getConfig().WEBHOOKS;
        const delivery = await this.deliveries.findDelivery(Number(payload?.deliveryId));
        if (!delivery) {
            throw new PermanentJobError(`The webhook delivery ${payload?.deliveryId} does not exist`);
        }
        const endpoint = await this.endpoints.findEndpoint(delivery.endpoint_id);
        if (!endpoint || !endpoint.is_active) {
            await this.deliveries.setStatus(delivery.id, "canceled", "the endpoint was deleted or turned off");
            return;
        }

        let secret: string;
        try {
            secret = new SecretBox(settings.ENCRYPTION_KEY).decrypt(endpoint.secret_encrypted, endpointSecretContext(endpoint.user_id)).toString("utf8");
            parseWebhookUrl(endpoint.url, settings);
        } catch (error: any) {
            // A changed WEBHOOKS.ENCRYPTION_KEY, or a URL that is not allowed any more: retrying cannot help
            await this.deliveries.recordAttempt(delivery.id, { status: "failed", responseCode: null, durationMs: null, responseBody: null,
                                                                error: String(error?.message ?? error), delivered: false });
            throw new PermanentJobError(String(error?.message ?? error));
        }

        const result = await this.send({
            url: endpoint.url,
            body: delivery.payload,
            headers: {
                "Content-Type": "application/json",
                "User-Agent": "Tenshi-Webhooks/2.0",
                [WEBHOOK_SIGNATURE_HEADER]: signWebhook(secret, delivery.payload),
                "Tenshi-Event": delivery.event,
                "Tenshi-Delivery": String(delivery.id),
                "Tenshi-Event-Id": delivery.event_id,
            },
            timeoutMs: settings.TIMEOUT_MS,
            maxResponseBytes: settings.MAX_RESPONSE_BYTES,
            lookup: guardedLookup(settings),
        });

        const blocked = result.error !== null && /SSRF protection/.test(result.error);
        const finalFailure = !result.ok && (context.isLastAttempt || blocked);
        await this.deliveries.recordAttempt(delivery.id, {
            status: result.ok ? "succeeded" : finalFailure ? "failed" : "retrying",
            responseCode: result.status, durationMs: result.durationMs, responseBody: result.body, error: result.error, delivered: result.ok,
        });
        if (!result.ok) {
            const message = `The webhook delivery ${delivery.id} to endpoint ${endpoint.id} failed: ${result.error}`;
            throw blocked ? new PermanentJobError(message) : new Error(message);
        }
    }
}
