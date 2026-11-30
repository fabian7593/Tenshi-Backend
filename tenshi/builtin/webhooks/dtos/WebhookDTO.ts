import { WebhookEndpoint } from "@TenshiJS/entity/WebhookEndpoint";
import { WebhookDelivery } from "@TenshiJS/entity/WebhookDelivery";

/** An endpoint as the API answers it (never the encrypted secret). */
export function endpointToResponse(endpoint: WebhookEndpoint): Record<string, unknown> {
    let events: unknown = [];
    try {
        events = JSON.parse(endpoint.events);
    } catch {
        events = [];
    }
    return {
        id: endpoint.id,
        user_id: endpoint.user_id,
        url: endpoint.url,
        description: endpoint.description,
        events,
        is_active: Boolean(endpoint.is_active),
        created_date: endpoint.created_date,
        updated_date: endpoint.updated_date,
    };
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
