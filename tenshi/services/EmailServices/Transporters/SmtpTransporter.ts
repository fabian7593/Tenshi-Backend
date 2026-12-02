import nodemailer from 'nodemailer';
import type { SendMailOptions, Transporter } from 'nodemailer';
import { IEmailTransporter } from 'tenshi/services/EmailServices/Interfaces/IEmailTransporter';
import { IEmailOptions } from 'tenshi/services/EmailServices/Interfaces/IEmailOptions';
import { buildFromHeader, emailAddress, safeHeaders } from 'tenshi/services/EmailServices/EmailFrom';
import { htmlToPlainText } from 'tenshi/services/EmailServices/PlainText';
import { ConstLogs } from 'tenshi/consts/Const';
import logger from 'tenshi/utils/logger';

/** The SMTP settings (EMAIL of tenshi-config.json). */
export interface SmtpSettings {
    HOST: string;
    PORT: number;
    SECURE: boolean;
    AUTH_USER: string;
    AUTH_PASSWORD: string;
    EMAIL_FROM: string;
}

/** Whether there is something to connect to: a HOST. */
export function isSmtpConfigured(settings: SmtpSettings): boolean {
    return Boolean(settings.HOST);
}

/**
 * Generic SMTP (nodemailer): any server with HOST, PORT and SECURE (and AUTH_USER/AUTH_PASSWORD when
 * it needs them). No provider is built in: for example Brevo's SMTP relay is HOST smtp-relay.brevo.com,
 * PORT 587, SECURE false, with the SMTP login and key of the account (see README, Email).
 * Every email is multipart (HTML and plain text).
 */
export class SmtpTransporter implements IEmailTransporter {
    readonly name = "smtp";
    private readonly transporter: Transporter;
    private readonly settings: SmtpSettings;

    constructor(settings: SmtpSettings, transporter?: Transporter) {
        this.settings = settings;
        const auth = settings.AUTH_USER ? { user: settings.AUTH_USER, pass: settings.AUTH_PASSWORD } : undefined;
        this.transporter = transporter ??
            nodemailer.createTransport({ host: settings.HOST, port: settings.PORT, secure: settings.SECURE, auth });
    }

    async sendMail(options: IEmailOptions): Promise<boolean> {
        const mailOptions: SendMailOptions = {
            from: buildFromHeader(this.settings.EMAIL_FROM, options.fromName),
            to: options.toMail,
            subject: options.subject,
            html: options.message,
            text: options.text ?? htmlToPlainText(options.message),
            attachments: options.attachments || [],
        };
        const replyTo = emailAddress(options.replyTo);
        if (replyTo) mailOptions.replyTo = replyTo;
        const headers = safeHeaders(options.headers);
        if (Object.keys(headers).length > 0) mailOptions.headers = headers;

        try {
            await this.transporter.sendMail(mailOptions);
            return true;
        } catch (error: any) {
            // Only the error text: never the message (it carries activation and reset links)
            await logger(ConstLogs.LOG_ERROR, `SmtpTransporter.sendMail: ` + (error?.message ?? error));
            return false;
        }
    }
}
