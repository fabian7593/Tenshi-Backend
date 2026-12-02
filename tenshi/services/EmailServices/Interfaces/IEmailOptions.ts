/*
    The options of one email message.
*/
export interface IEmailOptions {
    toMail: string;
    subject: string;
    /** HTML body */
    message: string;
    /** Plain-text body; made from the HTML when missing (every email goes out as multipart) */
    text?: string;
    /** Display name of the sender for this email (the address is always EMAIL.EMAIL_FROM) */
    fromName?: string;
    /** One plain address for the replies */
    replyTo?: string;
    /**
     * "transactional" (default): the account and its security; sent always, except to an address that bounced.
     * "news": news and marketing; sent only to an address whose status is "ok" (see EmailDelivery.ts) and with the List-Unsubscribe headers.
     */
    category?: "transactional" | "news";
    /** Extra headers (for example List-Unsubscribe); a value with a line break is refused by the transporters */
    headers?: Record<string, string>;
    attachments?: Array<{
        filename: string;  // File name
        path?: string;     // path of the archive
        content?: Buffer;  // Buffer content
    }>;
}
