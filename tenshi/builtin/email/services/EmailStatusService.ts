import ConfigManager from "@TenshiJS/config/ConfigManager";
import { ConstTemplate } from "@TenshiJS/consts/Const";
import { Language } from "@TenshiJS/i18n/Languages";
import { pickLanguage } from "@TenshiJS/i18n/ActiveLanguages";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { newsConsent, newsletterOn } from "@TenshiJS/privacy/NewsConsent";
import { AnnouncementService } from "@TenshiJS/builtin/email/services/AnnouncementService";
import { renderEmail } from "@TenshiJS/services/EmailServices/EmailCatalog";
import EmailService from "@TenshiJS/services/EmailServices/EmailService";
import { emailMetrics } from "@TenshiJS/services/EmailServices/EmailDelivery";
import { isSmtpConfigured } from "@TenshiJS/services/EmailServices/Transporters/SmtpTransporter";

/*
    Phase 4, step 6: whether the email of the platform works, for the Email screen of the super admin, and "Send a test email" to
    the address of who asks. It never answers a secret: only which provider, whether it has what it needs, the sender address and
    what this process counted since it started.

      connected       a provider with its settings (or a transporter of the application): emails go out
      not_configured  the provider chosen lacks its settings (a host, a key): nothing goes out, the log says which key
      log             EMAIL.PROVIDER "log": nothing goes out on purpose (development and tests)
      outbox          EMAIL.PROVIDER "outbox": nothing goes out, each email is saved in a folder (development only)
*/

export type EmailState = "connected" | "not_configured" | "log" | "outbox";

export interface EmailSettingsView {
    provider: string;
    state: EmailState;
    /** The sender address (EMAIL.EMAIL_FROM), "" when it is not set */
    from: string;
    /** EMAIL.USE_QUEUE: the emails go through the queue, retried when the provider fails */
    queue: boolean;
    /** Whether bounces and complaints come back from the provider (its webhook has a secret) */
    tracks_bounces: boolean;
    /** The consent the news need (EMAIL.ANNOUNCEMENT_CONSENT, or "marketing" with EMAIL.NEWSLETTER on), or null */
    announcement_consent: string | null;
    /** EMAIL.NEWSLETTER.ENABLED: people are asked, and only who said yes gets the news */
    newsletter: boolean;
    /** What this process counted since it started */
    since_start: { sent: number; failed: number; not_sent: number };
    /** Who gets the news today, and the people by state of their address: who does not want news, whose address bounced or complained */
    people: { subscribed: number; unsubscribed: number; bounced: number; complained: number };
}

/** The test email in each language (the module email keeps its own few texts). */
const TEST_TEXTS: Record<Language, { subject: string; body: string }> = {
    en: { subject: "A test email", body: "Email works: this message left the platform and reached you.\n\nYou asked for it from the Email screen. Nobody else got it." },
    es: { subject: "Un correo de prueba", body: "El correo funciona: este mensaje salió de la plataforma y te llegó.\n\nLo pediste desde la pantalla de Correo. Nadie más lo recibió." },
    "pt-BR": { subject: "Um email de teste", body: "O email funciona: esta mensagem saiu da plataforma e chegou até você.\n\nVocê pediu pela tela de Email. Ninguém mais recebeu." },
    "zh-CN": { subject: "测试邮件", body: "邮件正常：这封邮件从平台发出并送达了你。\n\n这是你在「邮件」页面请求的，其他人不会收到。" },
    ja: { subject: "テストメール", body: "メールは正常です。このメッセージはプラットフォームから送信され、あなたに届きました。\n\nメール画面から依頼されたものです。ほかの人には送られていません。" },
};

const KNOWN = ["smtp", "brevo", "resend", "log", "outbox"];

export class EmailStatusService {

    /** The state of the provider from the configuration (and the transporter in use, when the application set its own). */
    state(): { provider: string; state: EmailState } {
        const email = ConfigManager.getInstance().getConfig().EMAIL;
        const inUse = EmailService.getInstance().getTransporterName();
        // A transporter of the application (EmailService.useTransporter) is not one of the providers of the configuration
        if (!KNOWN.includes(inUse)) return { provider: "custom", state: "connected" };
        switch (email.PROVIDER) {
            case "log": return { provider: "log", state: "log" };
            case "outbox": return { provider: "outbox", state: "outbox" };
            case "brevo": return { provider: "brevo", state: email.BREVO_API_KEY ? "connected" : "not_configured" };
            case "resend": return { provider: "resend", state: email.RESEND_API_KEY ? "connected" : "not_configured" };
            default: return { provider: "smtp", state: isSmtpConfigured(email) ? "connected" : "not_configured" };
        }
    }

    async settings(): Promise<EmailSettingsView> {
        const email = ConfigManager.getInstance().getConfig().EMAIL;
        const { provider, state } = this.state();
        const counts = emailMetrics.snapshot();
        const rows: Array<{ email_status: string; people: number }> = await (await Database.getInstance()).query(
            "SELECT email_status, COUNT(*) AS people FROM users WHERE is_deleted = 0 AND email_status IN ('unsubscribed', 'bounced', 'complained') GROUP BY email_status");
        const people = (status: string): number => Number(rows.find(row => row.email_status === status)?.people ?? 0);
        return {
            provider, state,
            from: email.EMAIL_FROM ?? "",
            queue: email.USE_QUEUE === true,
            tracks_bounces: provider === "resend" && Boolean(email.RESEND_WEBHOOK_SECRET),
            announcement_consent: newsConsent()?.type ?? null,
            newsletter: newsletterOn(),
            since_start: { sent: counts.sent, failed: counts.failed, not_sent: counts.suppressed },
            people: { subscribed: await new AnnouncementService().subscribed(), unsubscribed: people("unsubscribed"), bounced: people("bounced"), complained: people("complained") },
        };
    }

    /**
     * Sends the test email to the address of [userId], now (never through the queue: the answer says whether the provider took
     * it). sent false: the provider refused it or failed (the log of the server says why).
     */
    async sendTest(userId: string): Promise<{ sent: boolean; to: string; state: EmailState }> {
        const [user] = await (await Database.getInstance()).query(
            "SELECT email, first_name, last_name, language FROM users WHERE id = ? AND is_deleted = 0 LIMIT 1", [userId]);
        const { state } = this.state();
        if (!user) return { sent: false, to: "", state };
        const language = pickLanguage(user.language);
        const texts = TEST_TEXTS[language] ?? TEST_TEXTS.en;
        const rendered = renderEmail(ConstTemplate.GENERIC_TEMPLATE_EMAIL, language, {
            userName: [user.first_name, user.last_name].filter(Boolean).join(" "),
            emailSubject: texts.subject,
            emailContent: texts.body,
        });
        const sent = await EmailService.getInstance().sendNow({
            toMail: user.email, subject: rendered.subject, message: rendered.html, attachments: [], category: "transactional",
        });
        return { sent, to: String(user.email), state };
    }
}
