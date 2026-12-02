import fs from 'fs';
import path from 'path';
import nodemailer from 'nodemailer';
import { IEmailTransporter } from 'tenshi/services/EmailServices/Interfaces/IEmailTransporter';
import { IEmailOptions } from 'tenshi/services/EmailServices/Interfaces/IEmailOptions';
import { buildFromHeader, emailAddress, safeHeaders } from 'tenshi/services/EmailServices/EmailFrom';
import { htmlToPlainText } from 'tenshi/services/EmailServices/PlainText';
import { ConstLogs } from 'tenshi/consts/Const';
import logger from 'tenshi/utils/logger';

/** Where the emails go when EMAIL.OUTBOX_DIR is empty (relative to the folder the server runs from). */
export const DEFAULT_OUTBOX_DIR = "./.tenshi/outbox";

export interface OutboxSettings {
    EMAIL_FROM: string;
    OUTBOX_DIR: string;
}

/** A piece of text made safe for a file name: lower case letters, digits, "." "-" and "_" only. */
export function fileNamePart(text: string, maxLength: number): string {
    const clean = String(text ?? "")
        .normalize("NFKD").replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-")
        .replace(/\.{2,}/g, ".")
        .replace(/^[-.]+|[-.]+$/g, "")
        .slice(0, maxLength)
        .replace(/[-.]+$/g, "");
    return clean === "" ? "x" : clean;
}

/**
 * Development only (EMAIL.PROVIDER = "outbox"): every email is saved in EMAIL.OUTBOX_DIR as a .html
 * (open it in a browser, click the link) and a .eml (open it in a mail client), and nothing is sent.
 * The file name is `<date>_<recipient>_<subject>`. The log only says where the file is: the body
 * carries activation and reset links, so it is never logged. The production startup guard refuses it.
 */
export class OutboxTransporter implements IEmailTransporter {
    readonly name = "outbox";
    readonly dir: string;
    private counter = 0;

    constructor(private readonly settings: OutboxSettings) {
        this.dir = path.resolve(settings.OUTBOX_DIR || DEFAULT_OUTBOX_DIR);
    }

    /** The file name without extension; the counter keeps two emails of the same millisecond apart. */
    private baseName(options: IEmailOptions, now: Date): string {
        const stamp = now.toISOString().replace(/[-:.]/g, "").replace("T", "-").replace("Z", "");
        const unique = String(this.counter++ % 1000).padStart(3, "0");
        return `${stamp}-${unique}_${fileNamePart(options.toMail, 40)}_${fileNamePart(options.subject, 50)}`;
    }

    async sendMail(options: IEmailOptions): Promise<boolean> {
        try {
            const text = options.text ?? htmlToPlainText(options.message);
            const stream = nodemailer.createTransport({ streamTransport: true, buffer: true });
            const mailOptions: any = {
                from: buildFromHeader(this.settings.EMAIL_FROM || "no-reply@example.com", options.fromName),
                to: options.toMail,
                subject: options.subject,
                html: options.message,
                text,
                attachments: options.attachments || [],
            };
            const replyTo = emailAddress(options.replyTo);
            if (replyTo) mailOptions.replyTo = replyTo;
            const headers = safeHeaders(options.headers);
            if (Object.keys(headers).length > 0) mailOptions.headers = headers;
            const info: any = await stream.sendMail(mailOptions);

            await fs.promises.mkdir(this.dir, { recursive: true });
            const base = path.join(this.dir, this.baseName(options, new Date()));
            await fs.promises.writeFile(`${base}.html`, options.message, "utf-8");
            await fs.promises.writeFile(`${base}.eml`, info.message);
            logger(ConstLogs.SERVER, `OutboxTransporter: email saved to ${base}.html (and .eml)`);
            return true;
        } catch (error: any) {
            await logger(ConstLogs.LOG_ERROR, `OutboxTransporter.sendMail: ` + (error?.message ?? error));
            return false;
        }
    }
}
