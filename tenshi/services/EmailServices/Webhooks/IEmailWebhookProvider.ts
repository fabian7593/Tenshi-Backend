import { IncomingHttpHeaders } from "http";
import { EmailStatus } from "tenshi/services/EmailServices/EmailDelivery";

/*
    The contract of a provider of delivery webhooks (bounces and complaints), the same shape as IEmailTransporter: one class per
    provider, a registry (EmailWebhookRegistry.ts) and the route POST /email/webhooks/:provider, which only does:

        provider.verify(request)   the signature and the age of the request (throws EmailWebhookError "invalid_signature")
        provider.parse(request)    what happened, as EmailDeliveryEvent[]

    To support another provider (for example Brevo) write a class that implements this interface and register it:

        registerEmailWebhookProvider(new BrevoWebhookProvider());   // POST /email/webhooks/brevo
*/

/** What the route gives the provider: the exact bytes that were received (the signature is over them) and the headers. */
export interface EmailWebhookRequest {
    rawBody: Buffer;
    headers: IncomingHttpHeaders;
}

/** A change of the delivery state of one address. */
export interface EmailDeliveryEvent {
    /** "bounced" = a hard bounce (the address does not exist or refuses); "complained" = marked as spam */
    status: Extract<EmailStatus, "bounced" | "complained">;
    email: string;
}

export interface IEmailWebhookProvider {
    /** The name in the route: POST /email/webhooks/<name> ("resend") */
    readonly name: string;
    /** Whether the provider has what it needs (its secret): without it the route answers 503 */
    isConfigured(): boolean;
    /** Throws EmailWebhookError("invalid_signature") when the request is not signed by the provider, or is too old. */
    verify(request: EmailWebhookRequest): void;
    /** The events that change the state of an address (a soft bounce, a delivery or an opening is not one). */
    parse(request: EmailWebhookRequest): EmailDeliveryEvent[];
}

export type EmailWebhookCode = "unknown_provider" | "not_configured" | "invalid_signature" | "invalid_body";

export class EmailWebhookError extends Error {
    constructor(public readonly code: EmailWebhookCode, message: string) {
        super(message);
        this.name = "EmailWebhookError";
    }
}