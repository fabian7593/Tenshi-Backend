import { sendTemplatedEmail } from "@TenshiJS/services/EmailServices/SendTemplatedEmail";

/*
    The emails that tell a user about something that happened to the account (2FA on and off, account locked,
    new device, account deleted, welcome...). They are a courtesy: a failure is never thrown, so the action
    that caused them is never undone because an email could not be built or sent.
*/

/** What an email needs to know about its receiver. */
export interface EmailReceiver {
    email: string;
    language?: string | null;
    first_name?: string | null;
    last_name?: string | null;
}

/** The name an email greets (first and last name, without extra spaces). */
export function displayName(receiver: EmailReceiver): string {
    return `${receiver.first_name ?? ""} ${receiver.last_name ?? ""}`.trim();
}

/**
 * Sends the email [id] of the catalog to [receiver]; true when the transport accepted it, false on any failure. [fromName] is the display
 * name of the sender (white label: the company); null keeps the sender name of the SaaS. [attachments] travel with it.
 */
export async function sendAccountEmail(receiver: EmailReceiver, id: string, variables: Record<string, string> = {}, fromName: string | null = null,
                                       attachments: Array<{ filename: string; content: Buffer }> = []): Promise<boolean> {
    try {
        if (!receiver.email) return false;
        return await sendTemplatedEmail(id, receiver.email, receiver.language ?? null, { userName: displayName(receiver), ...variables }, attachments, fromName);
    } catch {
        return false;
    }
}
