import { IEmailTransporter } from 'tenshi/services/EmailServices/Interfaces/IEmailTransporter';
import { IEmailOptions } from 'tenshi/services/EmailServices/Interfaces/IEmailOptions';
import { safeHeaders, buildFromHeader, emailAddress } from 'tenshi/services/EmailServices/EmailFrom';
import { htmlToPlainText } from 'tenshi/services/EmailServices/PlainText';
import { ConstLogs } from 'tenshi/consts/Const';
import logger from 'tenshi/utils/logger';

/** The transactional email API of Brevo, v3 (https://developers.brevo.com/reference/sendtransacemail). */
export const BREVO_API_URL = "https://api.brevo.com/v3/smtp/email";

export interface BrevoSettings {
    BREVO_API_KEY: string;
    EMAIL_FROM: string;
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) =>
    Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** "Name" <address> (or a bare address) → { name, email } as Brevo expects the sender. */
export function brevoSender(fromHeader: string): { email: string; name?: string } {
    const match = fromHeader.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
    if (!match) return { email: fromHeader.trim() };
    const name = match[1].trim();
    return name ? { name, email: match[2].trim() } : { email: match[2].trim() };
}

/**
 * Transporter for the Brevo HTTP API (EMAIL.PROVIDER = "brevo", EMAIL.BREVO_API_KEY or the
 * TENSHI_EMAIL_BREVO_API_KEY environment variable). It uses the fetch of Node (no SDK); the key
 * travels only in the api-key header. The sender address must be a sender verified in Brevo.
 *
 * Brevo can also be used as plain SMTP (PROVIDER "smtp" with its SMTP relay as HOST and the SMTP
 * key as AUTH_PASSWORD); the API avoids opening an SMTP connection from the server.
 */
export class BrevoTransporter implements IEmailTransporter {
    readonly name = "brevo";
    private readonly settings: BrevoSettings;
    private readonly fetchImpl: FetchLike;
    private readonly timeoutMs: number;

    constructor(settings: BrevoSettings, fetchImpl?: FetchLike, timeoutMs: number = 15_000) {
        if (!settings.BREVO_API_KEY) {
            throw new Error("EMAIL.BREVO_API_KEY is empty (needed by EMAIL.PROVIDER = \"brevo\")");
        }
        this.settings = settings;
        this.fetchImpl = fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
        this.timeoutMs = timeoutMs;
    }

    /** The JSON body of the request (without the key). */
    buildPayload(options: IEmailOptions): Record<string, unknown> {
        const payload: Record<string, unknown> = {
            sender: brevoSender(buildFromHeader(this.settings.EMAIL_FROM, options.fromName)),
            to: [{ email: options.toMail }],
            subject: options.subject,
            htmlContent: options.message,
            textContent: options.text ?? htmlToPlainText(options.message),
        };
        const replyTo = emailAddress(options.replyTo);
        if (replyTo) payload.replyTo = { email: replyTo };
        const headers = safeHeaders(options.headers);
        if (Object.keys(headers).length > 0) payload.headers = headers;
        const attachments = (options.attachments ?? []).filter(attachment => attachment.content);
        if (attachments.length > 0) {
            payload.attachment = attachments.map(attachment => ({ name: attachment.filename, content: attachment.content!.toString("base64") }));
        }
        return payload;
    }

    async sendMail(options: IEmailOptions): Promise<boolean> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        timer.unref?.();
        try {
            const response = await this.fetchImpl(BREVO_API_URL, {
                method: "POST",
                headers: { "api-key": this.settings.BREVO_API_KEY, "Content-Type": "application/json", "Accept": "application/json" },
                body: JSON.stringify(this.buildPayload(options)),
                signal: controller.signal,
            });
            if (!response.ok) {
                // The code and message of the API, never the request (it carries links)
                const detail = (await response.text().catch(() => "")).slice(0, 300);
                await logger(ConstLogs.LOG_ERROR, `BrevoTransporter.sendMail: HTTP ${response.status} ${detail}`);
                return false;
            }
            return true;
        } catch (error: any) {
            await logger(ConstLogs.LOG_ERROR, `BrevoTransporter.sendMail: ` + (error?.name === "AbortError" ? "timeout" : (error?.message ?? error)));
            return false;
        } finally {
            clearTimeout(timer);
        }
    }
}
