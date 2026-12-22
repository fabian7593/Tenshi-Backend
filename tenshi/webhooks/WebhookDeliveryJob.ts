import ConfigManager from "tenshi/config/ConfigManager";
import { WebhookEndpoint } from "tenshi/entity/WebhookEndpoint";
import { eventBus } from "tenshi/events/EventBus";
import { systemContext } from "tenshi/events/EventContext";
import { JobContext } from "tenshi/queue/JobQueue";
import { PermanentJobError } from "tenshi/queue/JobErrors";
import { SecretBox } from "tenshi/security/SecretBox";
import { WebhookEndpointRepository } from "tenshi/webhooks/WebhookEndpointRepository";
import { WebhookDeliveryRepository } from "tenshi/webhooks/WebhookDeliveryRepository";
import { WEBHOOK_SIGNATURE_HEADER, signWebhook } from "tenshi/webhooks/WebhookSignature";
import { guardedLookup, isRefusedLiteral, parseWebhookUrl, WebhookUrlError } from "tenshi/webhooks/SsrfGuard";
import { sendWebhook, WebhookSendRequest, WebhookSendResult } from "tenshi/webhooks/WebhookSender";

/*
    The work of one job "webhook.deliver": send one delivery, write how it went, and throw when it
    failed so the queue tries again later (backoff). After the last attempt the delivery is "failed"
    (the job is "dead"); the owner can send it again with POST /webhooks/deliveries/:id/redeliver.

    An endpoint that was deleted or paused cancels its pending deliveries (but a test: it is how a person checks a paused one).
    A URL refused by the SSRF guard is not retried: it will be refused again.

    Phase 4: the first attempt that fails marks the endpoint "failing since"; each delivery that ends failed counts one failure in a
    row, and a delivery that arrives sets it back to 0. After WEBHOOKS.PAUSE_AFTER_FAILURES failures in a row the endpoint pauses by
    itself and the event webhook.endpoint_paused tells its admins (the module webhooks sends the notice). The tests do not count.
*/

/** The event of a test delivery (the same as WEBHOOK_PING_EVENT of the dispatcher, which imports this file). */
const PING_EVENT = "webhook.ping";

/** The encryption context of the secret of an endpoint of a person or of the platform (SecretBox): it binds the value to its owner. */
export function endpointSecretContext(userId: string): string {
    return `webhook_endpoint:${userId}`;
}

/** The encryption context of [endpoint]: the one of its company (it stays when the person who created it leaves), else of its owner. */
export function endpointSecretContextOf(endpoint: Pick<WebhookEndpoint, "user_id" | "organization_id">): string {
    const organizationId = endpoint.organization_id;
    return organizationId !== null && organizationId !== undefined && organizationId !== ""
        ? `webhook_endpoint:org:${organizationId}` : endpointSecretContext(endpoint.user_id);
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
        const test = delivery.event === PING_EVENT;
        const endpoint = await this.endpoints.findEndpoint(delivery.endpoint_id);
        if (!endpoint || (!endpoint.is_active && !test)) {
            await this.deliveries.setStatus(delivery.id, "canceled", "the endpoint was deleted or paused");
            return;
        }

        let secret: string;
        try {
            secret = new SecretBox(settings.ENCRYPTION_KEY).decrypt(endpoint.secret_encrypted, endpointSecretContextOf(endpoint)).toString("utf8");
            const { hostname } = parseWebhookUrl(endpoint.url, settings);
            // Saved when private addresses were allowed (another environment, ALLOWED_HOSTS): it is not called now
            if (isRefusedLiteral(hostname, settings)) throw new WebhookUrlError(`Blocked: ${hostname} is a private or local address (SSRF protection)`);
        } catch (error: any) {
            // A changed WEBHOOKS.ENCRYPTION_KEY, or a URL that is not allowed any more: retrying cannot help
            await this.deliveries.recordAttempt(delivery.id, { status: "failed", responseCode: null, durationMs: null, responseBody: null,
                                                                error: String(error?.message ?? error), delivered: false });
            if (!test) await this.countFailure(endpoint);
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
        if (result.ok) {
            await this.endpoints.markWorking(endpoint.id);
            return;
        }
        // The person who sent a test reads there why it did not arrive: nothing failed in the platform, nothing to run again
        if (test) return;
        if (finalFailure) await this.countFailure(endpoint);
        else await this.endpoints.markFailing(endpoint.id, new Date());
        const message = `The webhook delivery ${delivery.id} to endpoint ${endpoint.id} failed: ${result.error}`;
        throw blocked ? new PermanentJobError(message) : new Error(message);
    }

    /** One more delivery that ended failed; the endpoint pauses by itself when it reaches WEBHOOKS.PAUSE_AFTER_FAILURES. */
    private async countFailure(endpoint: WebhookEndpoint): Promise<void> {
        const limit = ConfigManager.getInstance().getConfig().WEBHOOKS.PAUSE_AFTER_FAILURES;
        const failures = await this.endpoints.addFailure(endpoint.id, new Date());
        if (!(limit > 0) || failures < limit) return;
        if (!(await this.endpoints.pauseForFailures(endpoint.id))) return;
        await eventBus.publish("webhook.endpoint_paused", {
            endpointId: endpoint.id, userId: endpoint.user_id, organizationId: endpoint.organization_id ?? null, failures, context: systemContext(),
        });
    }
}
