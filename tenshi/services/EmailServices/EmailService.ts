/*
    The email service: sends a message through the configured transporter (smtp, resend, log...).
*/
import { IEmailTransporter } from 'tenshi/services/EmailServices/Interfaces/IEmailTransporter';
import { assertNotProbing } from 'tenshi/openapi/RouteProbe';
import { IEmailOptions } from 'tenshi/services/EmailServices/Interfaces/IEmailOptions';
import { EmailTransporterFactory } from 'tenshi/services/EmailServices/EmailTransporterFactory';
import { ConstLogs } from 'tenshi/consts/Const';
import logger from 'tenshi/utils/logger';
import ConfigManager from 'tenshi/config/ConfigManager';
import { emailMetrics, emailStatusOf, suppressionReason } from 'tenshi/services/EmailServices/EmailDelivery';
import { gaveNewsConsent } from 'tenshi/services/EmailServices/Newsletter';

export default class EmailService {
    private static instance: EmailService | null = null;
    private transporter: IEmailTransporter;
    /** true when the application set its own transporter (useTransporter): a configuration change keeps it */
    private custom = false;

    private constructor(transporterType: string | null = null) {
        this.transporter = EmailTransporterFactory.createEmailTransporter(transporterType);
    }

    public static getInstance(transporterType: string | null = null): EmailService {
        if (!EmailService.instance) {
            EmailService.instance = new EmailService(transporterType);
        }
        return EmailService.instance;
    }

    /** Uses the application's own transporter (or a test double) from now on. */
    public static useTransporter(transporter: IEmailTransporter): void {
        const service = EmailService.getInstance();
        service.transporter = transporter;
        service.custom = true;
    }

    /**
     * The configuration changed while the server runs: the transporter of EMAIL.PROVIDER is built
     * again with the new values (unless the application set its own with useTransporter).
     */
    public static refreshFromConfig(): void {
        const service = EmailService.instance;
        if (service && !service.custom) {
            service.transporter = EmailTransporterFactory.createEmailTransporter(null);
        }
    }

    /** Tests only: the next getInstance() reads EMAIL.PROVIDER again. */
    public static resetInstance(): void {
        EmailService.instance = null;
    }

    /** The transporter in use ("smtp", "resend", "log"...). */
    public getTransporterName(): string {
        return this.transporter.name ?? this.transporter.constructor.name;
    }

    /**
     * Sends an email; a failure is logged and never thrown (returns false).
     *
     * With EMAIL.USE_QUEUE the email becomes a job of the durable queue ("email.send") and this answers
     * true once the job is written: the worker sends it, and retries with backoff when the provider
     * fails, so a provider that is down for a while loses no email.
     */
    public async sendEmail(options: IEmailOptions): Promise<boolean> {
        assertNotProbing("The email");
        if (ConfigManager.getInstance().getConfig().EMAIL.USE_QUEUE === true) {
            try {
                // Loaded lazily: the queue reaches the database layer
                const { jobQueue } = require('tenshi/queue/JobQueue');
                await jobQueue.enqueue(EMAIL_JOB_TYPE, emailToJobPayload(options), { queue: "email" });
                return true;
            } catch (error) {
                await logger(ConstLogs.LOG_ERROR, `EmailService.sendEmail (queue): ` + error);
                return false;
            }
        }
        return this.sendNow(options);
    }

    /**
     * Sends at once with the transporter, without the queue. A failure is logged (returns false).
     * First the delivery state of the address (EmailDelivery.ts): an email that its category does not allow to that
     * state is not sent (returns false) and is counted in emailMetrics.
     */
    public async sendNow(options: IEmailOptions, alreadyChecked: boolean = false): Promise<boolean> {
        try {
            if (!alreadyChecked && await this.suppress(options)) return false;
            const sent = await this.transporter.sendMail(options);
            if (sent) emailMetrics.sent(); else emailMetrics.failed();
            return sent;
        } catch (error) {
            emailMetrics.failed();
            await logger(ConstLogs.LOG_ERROR, `EmailService.sendEmail: ` + error);
            return false;
        }
    }

    /**
     * Whether the delivery state of the address does not allow [options] (its category), or it is news and the account did not say yes
     * to them (Newsletter.ts): then it counts it and logs it (the reason and the category, never the address) and the email must not be
     * sent. A final answer: the queue does not retry it.
     */
    async suppress(options: IEmailOptions): Promise<boolean> {
        const category = options.category === "news" ? "news" : "transactional";
        const reason = suppressionReason(await emailStatusOf(options.toMail), category)
            ?? (category === "news" && !(await gaveNewsConsent(options.toMail)) ? "without consent" : null);
        if (reason === null) return false;
        emailMetrics.suppressed(reason, category);
        await logger(ConstLogs.SERVER, `EmailService: an email of category ${category} was not sent (the address is ${reason})`);
        return true;
    }

    /** What this process sent, failed and did not send (suppressed by the delivery state) since it started. */
    public static metrics() {
        return emailMetrics.snapshot();
    }

    /**
     * The handler of the queued emails (job "email.send"). A transporter that answers false (the
     * provider refused it or is down) throws, so the queue retries it.
     */
    public static registerQueueHandler(queue: { register: (type: string, handler: (payload: any) => unknown) => void }): void {
        queue.register(EMAIL_JOB_TYPE, async (payload: any) => {
            const service = EmailService.getInstance();
            const options = emailFromJobPayload(payload);
            // A suppressed email is a final answer: retrying it would never change it
            if (await service.suppress(options)) return;
            const sent = await service.sendNow(options, true);
            if (!sent) {
                throw new Error("The email transporter did not send the email (see the previous log line); it will be retried");
            }
        });
    }
}

/** The job type of the queued emails. */
export const EMAIL_JOB_TYPE = "email.send";

/** The options as JSON: attachment contents (Buffers) as base64 text. */
export function emailToJobPayload(options: IEmailOptions): any {
    return {
        ...options,
        attachments: (options.attachments ?? []).map(attachment => ({
            filename: attachment.filename,
            path: attachment.path,
            contentBase64: attachment.content ? Buffer.from(attachment.content).toString("base64") : undefined,
        })),
    };
}

/** The options back from the JSON of a job. */
export function emailFromJobPayload(payload: any): IEmailOptions {
    return {
        ...payload,
        attachments: (payload?.attachments ?? []).map((attachment: any) => ({
            filename: attachment.filename,
            path: attachment.path,
            content: attachment.contentBase64 ? Buffer.from(attachment.contentBase64, "base64") : undefined,
        })),
    };
}
