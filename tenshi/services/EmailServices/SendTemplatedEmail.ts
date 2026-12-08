import EmailService from "tenshi/services/EmailServices/EmailService";
import { renderEmail } from "tenshi/services/EmailServices/EmailCatalog";

/**
 * Builds the email [id] of the catalog (EmailCatalog.ts) and sends it to [toMail] in [language]: its category and, for the
 * news, its unsubscribe headers go with it. [attachments] are files that travel with it (the PDF of a receipt). [fromName] is the display name
 * of the sender (a white label company sends its invitations in its own name; the address never changes). A failure is logged and answers false (never thrown).
 */
export async function sendTemplatedEmail(id: string, toMail: string, language: string | null, variables: Record<string, string> = {},
                                         attachments: Array<{ filename: string; content: Buffer }> = [], fromName: string | null = null): Promise<boolean> {
    const email = renderEmail(id, language, variables);
    return EmailService.getInstance().sendEmail({
        toMail,
        subject: email.subject,
        message: email.html,
        attachments,
        ...(fromName !== null && fromName.trim() !== "" ? { fromName } : {}),
        category: email.category,
        ...(email.headers ? { headers: email.headers } : {}),
    });
}
