import { IEmailTransporter } from 'tenshi/services/EmailServices/Interfaces/IEmailTransporter';
import { IEmailOptions } from 'tenshi/services/EmailServices/Interfaces/IEmailOptions';
import { buildFromHeader, emailAddress, safeHeaders } from 'tenshi/services/EmailServices/EmailFrom';
import { htmlToPlainText } from 'tenshi/services/EmailServices/PlainText';
import { ConstLogs } from 'tenshi/consts/Const';
import logger from 'tenshi/utils/logger';

/** The API of Resend (https://resend.com/docs/api-reference/emails/send-email). */
export const RESEND_API_URL = "https://api.resend.com/emails";

export interface ResendSettings {
    RESEND_API_KEY: string;
    EMAIL_FROM: string;
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) =>
    Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/**
 * Optional transporter for the Resend HTTP API (EMAIL.PROVIDER = "resend", EMAIL.RESEND_API_KEY).
 * It uses the fetch of Node (no SDK). The EMAIL_FROM domain must be verified in Resend.
 */
export class ResendTransporter implements IEmailTransporter {
    readonly name = "resend";
    private readonly settings: ResendSettings;
    private readonly fetchImpl: FetchLike;
    private readonly timeoutMs: number;

    constructor(settings: ResendSettings, fetchImpl?: FetchLike, timeoutMs: number = 15_000) {
        if (!settings.RESEND_API_KEY) {
            throw new Error("EMAIL.RESEND_API_KEY is empty (needed by EMAIL.PROVIDER = \"resend\")");
        }
        this.settings = settings;
        this.fetchImpl = fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
        this.timeoutMs = timeoutMs;
    }

    /** The JSON body of the request (without the key). */
    buildPayload(options: IEmailOptions): Record<string, unknown> {
        const payload: Record<string, unknown> = {
            from: buildFromHeader(this.settings.EMAIL_FROM, options.fromName),
            to: [options.toMail],
            subject: options.subject,
            html: options.message,
            text: options.text ?? htmlToPlainText(options.message),
        };
        const replyTo = emailAddress(options.replyTo);
        if (replyTo) payload.reply_to = replyTo;
        const headers = safeHeaders(options.headers);
        if (Object.keys(headers).length > 0) payload.headers = headers;
        if (options.attachments && options.attachments.length > 0) {
            payload.attachments = options.attachments
                .filter(attachment => attachment.content)
                .map(attachment => ({ filename: attachment.filename, content: attachment.content!.toString("base64") }));
        }
        return payload;
    }

    async sendMail(options: IEmailOptions): Promise<boolean> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        timer.unref?.();
        try {
            const response = await this.fetchImpl(RESEND_API_URL, {
                method: "POST",
                headers: { "Authorization": `Bearer ${this.settings.RESEND_API_KEY}`, "Content-Type": "application/json" },
                body: JSON.stringify(this.buildPayload(options)),
                signal: controller.signal,
            });
            if (!response.ok) {
                // The error name and message of the API, never the request (it carries links)
                const detail = (await response.text().catch(() => "")).slice(0, 300);
                await logger(ConstLogs.LOG_ERROR, `ResendTransporter.sendMail: HTTP ${response.status} ${detail}`);
                return false;
            }
            return true;
        } catch (error: any) {
            await logger(ConstLogs.LOG_ERROR, `ResendTransporter.sendMail: ` + (error?.name === "AbortError" ? "timeout" : (error?.message ?? error)));
            return false;
        } finally {
            clearTimeout(timer);
        }
    }
}
