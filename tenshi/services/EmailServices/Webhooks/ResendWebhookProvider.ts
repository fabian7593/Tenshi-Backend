import { createHmac } from "crypto";
import ConfigManager from "tenshi/config/ConfigManager";
import { safeEqual } from "tenshi/utils/encryptionUtils";
import { EmailDeliveryEvent, EmailWebhookError, EmailWebhookRequest, IEmailWebhookProvider } from "tenshi/services/EmailServices/Webhooks/IEmailWebhookProvider";

/** A request older (or newer) than this many seconds is refused: a captured request cannot be sent again later. */
export const SVIX_TOLERANCE_SECONDS = 300;

/**
 * Verifies a webhook signed with Svix (the way Resend signs its webhooks, https://docs.svix.com/receiving/verifying-payloads/how-manual):
 *   headers  svix-id, svix-timestamp, svix-signature ("v1,<base64>", several separated by a space while a secret rotates)
 *   signed   `${svix-id}.${svix-timestamp}.${raw body}` with HMAC-SHA256, the key being the base64 part of "whsec_<key>"
 * Returns nothing; throws EmailWebhookError("invalid_signature") when it does not hold. Constant-time comparison, no library.
 */
export function verifySvix(secret: string, request: EmailWebhookRequest, now: Date = new Date()): void {
    const header = (name: string): string => {
        const value = request.headers[name];
        return Array.isArray(value) ? String(value[0] ?? "") : String(value ?? "");
    };
    const id = header("svix-id");
    const timestamp = header("svix-timestamp");
    const signatures = header("svix-signature");
    const invalid = () => new EmailWebhookError("invalid_signature", "The signature of the webhook is not valid");
    if (id === "" || timestamp === "" || signatures === "" || !/^\d{1,12}$/.test(timestamp)) throw invalid();
    if (Math.abs(Math.floor(now.getTime() / 1000) - Number(timestamp)) > SVIX_TOLERANCE_SECONDS) throw invalid();

    const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret, "base64");
    const expected = createHmac("sha256", key).update(`${id}.${timestamp}.`).update(request.rawBody).digest("base64");
    const matches = signatures.split(" ").some(part => {
        const [version, signature] = part.split(",");
        return version === "v1" && typeof signature === "string" && safeEqual(expected, signature);
    });
    if (!matches) throw invalid();
}

/**
 * The webhook of Resend (POST /email/webhooks/resend, the secret is EMAIL.RESEND_WEBHOOK_SECRET). Only two events change the
 * state: email.bounced of type "Permanent" (a hard bounce: "bounced") and email.complained ("complained"). A temporary bounce,
 * a delivery, an opening or a click change nothing.
 */
export class ResendWebhookProvider implements IEmailWebhookProvider {
    readonly name = "resend";

    private secret(): string {
        return String(ConfigManager.getInstance().getConfig().EMAIL.RESEND_WEBHOOK_SECRET ?? "");
    }

    isConfigured(): boolean {
        return this.secret() !== "";
    }

    verify(request: EmailWebhookRequest): void {
        verifySvix(this.secret(), request);
    }

    parse(request: EmailWebhookRequest): EmailDeliveryEvent[] {
        let body: any;
        try {
            body = JSON.parse(request.rawBody.toString("utf8"));
        } catch {
            throw new EmailWebhookError("invalid_body", "The body of the webhook is not JSON");
        }
        if (body === null || typeof body !== "object") {
            throw new EmailWebhookError("invalid_body", "The body of the webhook is not an object");
        }
        let status: EmailDeliveryEvent["status"] | null = null;
        if (body.type === "email.complained") status = "complained";
        if (body.type === "email.bounced" && String(body.data?.bounce?.type ?? "").toLowerCase() === "permanent") status = "bounced";
        if (status === null) return [];
        const recipients: unknown[] = Array.isArray(body.data?.to) ? body.data.to : (typeof body.data?.to === "string" ? [body.data.to] : []);
        return recipients
            .filter((email): email is string => typeof email === "string" && email.trim() !== "")
            .map(email => ({ status: status as EmailDeliveryEvent["status"], email: email.trim() }));
    }
}