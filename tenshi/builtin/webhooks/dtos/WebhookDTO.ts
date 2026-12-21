import { WebhookEndpoint } from "@TenshiJS/entity/WebhookEndpoint";
import { WebhookDelivery } from "@TenshiJS/entity/WebhookDelivery";
import { PAUSED_FOR_FAILURES } from "@TenshiJS/webhooks/WebhookEndpointRepository";
import { LastDelivery } from "@TenshiJS/webhooks/WebhookDeliveryRepository";
import { WEBHOOK_PING_EVENT } from "@TenshiJS/webhooks/WebhookDispatcher";

/** Phase 4: what the screens show of a destination. */
export type EndpointState = "working" | "failing" | "paused" | "paused_by_itself";

export function endpointStateOf(endpoint: Pick<WebhookEndpoint, "is_active" | "off_reason" | "failing_since">): EndpointState {
    if (!endpoint.is_active) return endpoint.off_reason === PAUSED_FOR_FAILURES ? "paused_by_itself" : "paused";
    return endpoint.failing_since ? "failing" : "working";
}

/** An endpoint as the API answers it (never the encrypted secret), with how its newest delivery went. */
export function endpointToResponse(endpoint: WebhookEndpoint, last: LastDelivery | null = null): Record<string, unknown> {
    let events: unknown = [];
    try {
        events = JSON.parse(endpoint.events);
    } catch {
        events = [];
    }
    return {
        id: endpoint.id,
        user_id: endpoint.user_id,
        organization_id: endpoint.organization_id ?? null,
        url: endpoint.url,
        description: endpoint.description,
        events,
        is_active: Boolean(endpoint.is_active),
        state: endpointStateOf(endpoint),
        off_reason: endpoint.off_reason ?? null,
        consecutive_failures: Number(endpoint.consecutive_failures ?? 0),
        failing_since: endpoint.failing_since ?? null,
        last_delivery: last === null ? null : { arrived: last.status === "succeeded", is_test: last.event === WEBHOOK_PING_EVENT, date: last.created_date },
        created_date: endpoint.created_date,
        updated_date: endpoint.updated_date,
    };
}

/** Phase 4: why a delivery did not arrive, as a stable code the screen says in words (null: it arrived, or it is still on its way). */
export type DeliveryReason = "answered_error" | "blocked" | "timeout" | "not_found" | "refused" | "unreachable" | "canceled";

export function deliveryReasonOf(delivery: Pick<WebhookDelivery, "status" | "response_code" | "last_error">): DeliveryReason | null {
    if (delivery.status === "succeeded") return null;
    if (delivery.status === "canceled") return "canceled";
    const error = String(delivery.last_error ?? "");
    if (delivery.response_code !== null && delivery.response_code !== undefined && Number(delivery.response_code) > 0) return "answered_error";
    if (error === "") return null;
    if (/SSRF protection|private or local address/i.test(error)) return "blocked";
    if (/no answer in|timeout|ETIMEDOUT/i.test(error)) return "timeout";
    if (/ENOTFOUND|EAI_AGAIN|cannot be resolved/i.test(error)) return "not_found";
    if (/ECONNREFUSED/i.test(error)) return "refused";
    return "unreachable";
}

/** A delivery as the API answers it (the body that was sent, and how it went). */
export function deliveryToResponse(delivery: WebhookDelivery): Record<string, unknown> {
    let payload: unknown = null;
    try {
        payload = JSON.parse(delivery.payload);
    } catch {
        payload = delivery.payload;
    }
    return {
        id: delivery.id,
        endpoint_id: delivery.endpoint_id,
        event: delivery.event,
        event_id: delivery.event_id,
        status: delivery.status,
        reason: deliveryReasonOf(delivery),
        attempts: Number(delivery.attempts),
        response_code: delivery.response_code,
        duration_ms: delivery.duration_ms,
        response_body: delivery.response_body,
        last_error: delivery.last_error,
        payload,
        created_date: delivery.created_date,
        delivered_at: delivery.delivered_at,
    };
}
