import ConfigManager from 'tenshi/config/ConfigManager';
import { IEmailTransporter } from 'tenshi/services/EmailServices/Interfaces/IEmailTransporter';
import { SmtpTransporter, isSmtpConfigured } from 'tenshi/services/EmailServices/Transporters/SmtpTransporter';
import { BrevoTransporter } from 'tenshi/services/EmailServices/Transporters/BrevoTransporter';
import { ResendTransporter } from 'tenshi/services/EmailServices/Transporters/ResendTransporter';
import { LogTransporter } from 'tenshi/services/EmailServices/Transporters/LogTransporter';
import { OutboxTransporter } from 'tenshi/services/EmailServices/Transporters/OutboxTransporter';

/**
 * The transporter of EMAIL.PROVIDER (or of [type] when given), the same pattern as the database
 * adapters (an interface, one transporter per provider, this factory):
 *   "smtp"   - any SMTP server: EMAIL.HOST, PORT, SECURE, AUTH_USER, AUTH_PASSWORD
 *              (for example the SMTP relay of your mail provider; no provider is built in)
 *   "brevo"  - Brevo HTTP API (EMAIL.BREVO_API_KEY)
 *   "resend" - Resend HTTP API (EMAIL.RESEND_API_KEY)
 *   "log"    - nothing is sent (development, tests)
 *   "outbox" - nothing is sent; each email is saved as .html and .eml in EMAIL.OUTBOX_DIR (development only)
 * A provider without its settings becomes "log" with a warning: nothing is sent by surprise and the
 * app never crashes because of the email configuration.
 */
export class EmailTransporterFactory {
    static createEmailTransporter(type: string | null = null): IEmailTransporter {
        const email = ConfigManager.getInstance().getConfig().EMAIL;
        const provider = type ?? email.PROVIDER ?? "smtp";

        switch (provider) {
            case "smtp":
                return isSmtpConfigured(email)
                    ? new SmtpTransporter(email)
                    : new LogTransporter("EMAIL.PROVIDER is \"smtp\" but EMAIL.HOST is empty");
            case "brevo":
                return email.BREVO_API_KEY
                    ? new BrevoTransporter(email)
                    : new LogTransporter("EMAIL.PROVIDER is \"brevo\" but EMAIL.BREVO_API_KEY is empty (TENSHI_EMAIL_BREVO_API_KEY)");
            case "resend":
                return email.RESEND_API_KEY
                    ? new ResendTransporter(email)
                    : new LogTransporter("EMAIL.PROVIDER is \"resend\" but EMAIL.RESEND_API_KEY is empty (TENSHI_EMAIL_RESEND_API_KEY)");
            case "log":
                return new LogTransporter();
            case "outbox":
                return new OutboxTransporter(email);
            default:
                throw new Error(`Transporter type ${provider} is not supported (use smtp, brevo, resend, log or outbox).`);
        }
    }
}
