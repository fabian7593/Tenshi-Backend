import { IEmailTransporter } from 'tenshi/services/EmailServices/Interfaces/IEmailTransporter';
import { IEmailOptions } from 'tenshi/services/EmailServices/Interfaces/IEmailOptions';
import { htmlToPlainText } from 'tenshi/services/EmailServices/PlainText';

/**
 * Sends nothing (EMAIL.PROVIDER = "log", or a provider without settings): development and tests.
 * It never writes the body anywhere (it carries activation and reset links); it only counts.
 *
 * When it replaces a provider without settings, it says so once, when it is created (at startup:
 * createApp() creates the email service), so a missing key is noticed before the first email.
 */
export class LogTransporter implements IEmailTransporter {
    readonly name = "log";
    private static warned = false;
    public sent = 0;

    constructor(readonly reason: string | null = null) {
        if (reason && !LogTransporter.warned) {
            LogTransporter.warned = true;
            console.warn(`Emails are not sent: ${reason}. Set the email settings (see README, Email) or EMAIL.PROVIDER = "log".`);
        }
    }

    async sendMail(options: IEmailOptions): Promise<boolean> {
        // Rendered like a real email, so a broken template still fails here
        htmlToPlainText(options.message);
        this.sent++;
        return true;
    }

    /** Tests only: the next transporter without settings warns again. */
    static resetWarningForTests(): void {
        LogTransporter.warned = false;
    }
}
