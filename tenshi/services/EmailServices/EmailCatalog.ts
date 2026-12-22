import ConfigManager from "tenshi/config/ConfigManager";
import { EmailLinkKind, emailLink } from "tenshi/services/EmailServices/EmailLinks";
import { escapeHtml, renderEmailLayout, EmailScheme } from "tenshi/services/EmailServices/Layout/EmailLayout";
import { resolveBrand } from "tenshi/services/EmailServices/Layout/EmailBrand";
import { htmlToPlainText } from "tenshi/services/EmailServices/PlainText";
import { unsubscribeHeaders } from "tenshi/services/EmailServices/Unsubscribe";
import { getEmailMessages } from "tenshi/utils/htmlTemplateUtils";
import { resolveLanguage } from "tenshi/i18n/Languages";

/*
    Every email Tenshi sends, in one list. Each one says its category (the delivery state of the address decides
    which are sent: see EmailDelivery.ts), its group, the link of its button and some sample data for the preview.
    The texts live in data/json/emailMessages/emailMessages.<language>.json under "<id>Subject", "<id>Title",
    "<id>Message" (and optionally "<id>Message2", "<id>Button", "<id>BoxLabel", "<id>Reason", "<id>Security").

    An application adds its own emails with registerEmailDefinition().
*/

export type EmailCategory = "transactional" | "news";
export type EmailGroup = "account" | "password" | "email" | "security" | "privacy" | "organization" | "billing" | "news";

export interface EmailDefinition {
    /** The prefix of its texts, e.g. "forgotPasswordEmail" */
    id: string;
    group: EmailGroup;
    category: EmailCategory;
    /** The button leads to this link (built with the "token" variable); without it the email has no button */
    link?: EmailLinkKind;
    /** The variable whose value is shown in the highlighted box (needs "<id>BoxLabel") */
    box?: string;
    /** true = adds the "if it was not you" note (every email of the security group has it) */
    securityNote?: boolean;
    /** true = the title ("emailSubject") and the text ("emailContent") come in the variables (plain text of the sender) */
    freeText?: boolean;
    /** Example data for the preview and the tests */
    sample: Record<string, string>;
}

const NAME = { userName: "Alex Rivera" };

export const EMAIL_DEFINITIONS: EmailDefinition[] = [
    // Account
    { id: "registerEmail", group: "account", category: "transactional", link: "confirm_account", sample: { ...NAME, token: "sample-token" } },
    { id: "registerExistingEmail", group: "account", category: "transactional", link: "login", securityNote: true, sample: NAME },
    { id: "welcomeEmail", group: "account", category: "transactional", link: "login", sample: NAME },
    { id: "accountCreatedByAdminEmail", group: "account", category: "transactional", link: "reset_password", sample: { ...NAME, token: "sample-token", minutes: "60" } },
    { id: "recoverUserByEmail", group: "account", category: "transactional", link: "recover_user", sample: { ...NAME, token: "sample-token" } },
    // Password
    { id: "forgotPasswordEmail", group: "password", category: "transactional", link: "reset_password", securityNote: true, sample: { ...NAME, token: "sample-token", minutes: "60" } },
    { id: "passwordChangedEmail", group: "password", category: "transactional", link: "forgot_password", securityNote: true, sample: NAME },
    // Email
    { id: "emailChangeConfirmEmail", group: "email", category: "transactional", link: "confirm_email", box: "newEmail", securityNote: true, sample: { ...NAME, token: "sample-token", newEmail: "new.address@example.com", minutes: "60" } },
    { id: "emailChangeRequestedEmail", group: "email", category: "transactional", link: "forgot_password", box: "newEmail", securityNote: true, sample: { ...NAME, newEmail: "new.address@example.com" } },
    { id: "emailChangedEmail", group: "email", category: "transactional", link: "login", box: "newEmail", securityNote: true, sample: { ...NAME, newEmail: "new.address@example.com" } },
    // Security
    { id: "twoFactorEnabledEmail", group: "security", category: "transactional", link: "forgot_password", securityNote: true, sample: NAME },
    { id: "twoFactorDisabledEmail", group: "security", category: "transactional", link: "forgot_password", securityNote: true, sample: NAME },
    { id: "recoveryCodesRegeneratedEmail", group: "security", category: "transactional", link: "forgot_password", securityNote: true, sample: NAME },
    { id: "accountLockedEmail", group: "security", category: "transactional", link: "forgot_password", securityNote: true, sample: { ...NAME, minutes: "15" } },
    { id: "newDeviceLoginEmail", group: "security", category: "transactional", link: "forgot_password", box: "device", securityNote: true, sample: { ...NAME, device: "Firefox on Windows", when: "2026-01-15 09:30 UTC" } },
    { id: "oauthLinkedEmail", group: "security", category: "transactional", link: "forgot_password", box: "provider", securityNote: true, sample: { ...NAME, provider: "GitHub", when: "2026-01-15 09:30 UTC" } },
    // Privacy
    { id: "accountDeletedEmail", group: "privacy", category: "transactional", sample: NAME },
    { id: "dataExportReadyEmail", group: "privacy", category: "transactional", link: "login", sample: { ...NAME, minutes: "60" } },
    // Organizations
    { id: "organizationInvitationEmail", group: "organization", category: "transactional", link: "accept_invitation", sample: { ...NAME, token: "sample-token", organization: "Acme Studio", place: "Tenshi", inviter: "Sam Lee", role: "Member" } },
    // Billing: the receipt of a payment (the PDF goes attached; sent when PAYMENTS.RECEIPTS.EMAIL is true)
    { id: "paymentReceiptEmail", group: "billing", category: "transactional", box: "number", sample: { ...NAME, number: "R-2026-000123", total: "USD 7.00", date: "2026-01-15", description: "Pro plan (monthly)" } },
    // News: the generic one a project reuses
    // The text comes from the caller: "emailSubject" is the title and "emailContent" the body
    { id: "notificationEmail", group: "account", category: "transactional", freeText: true, sample: { ...NAME, emailSubject: "Your report is ready", emailContent: "The report you asked for is ready to read.", buttonLabel: "Open report", buttonUrl: "https://example.com/reports/1" } },
    { id: "newsEmail", group: "news", category: "news", freeText: true, sample: { ...NAME, userId: "1", emailSubject: "What is new this month", emailContent: "We shipped faster sign-in and a cleaner dashboard.", buttonLabel: "Read more", buttonUrl: "https://example.com/news" } },
];

const registry = new Map<string, EmailDefinition>(EMAIL_DEFINITIONS.map(def => [def.id, def]));

/** The application adds (or replaces) an email: its texts go in its own emailMessages files. */
export function registerEmailDefinition(definition: EmailDefinition): void {
    registry.set(definition.id, definition);
}

export function emailDefinition(id: string): EmailDefinition | undefined {
    return registry.get(id);
}

export function allEmailDefinitions(): EmailDefinition[] {
    return Array.from(registry.values());
}

export interface RenderedEmail {
    id: string;
    category: EmailCategory;
    subject: string;
    html: string;
    text: string;
    /** The address the button leads to ("" when there is no button) */
    url: string;
    /** List-Unsubscribe headers for the emails of news (when "userId" is given) */
    headers?: Record<string, string>;
}

export interface RenderOptions {
    scheme?: EmailScheme;
}

/** Replaces {{ name }} with the escaped value of the variable (an unknown name becomes empty). */
function fill(text: string | undefined, variables: Record<string, string>): string {
    return String(text ?? "").replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_m, key: string) => escapeHtml(variables[key] ?? ""));
}

/**
 * Builds an email: subject, HTML and plain text, in [language] (any form of a tag; the default language of the server when it is
 * null). The sends choose an active language first (SendTemplatedEmail); the preview shows any. [variables] may carry "token" (the link of the button),
 * "userId" (the unsubscribe of the news) and the data its text uses.
 */
export function renderEmail(id: string, language: string | null, variables: Record<string, string> = {}, options: RenderOptions = {}): RenderedEmail {
    const definition = registry.get(id);
    if (!definition) throw new Error(`Unknown email "${id}"`);
    const config = ConfigManager.getInstance().getConfig();
    const lang = resolveLanguage(language) ?? (language || config.SERVER.DEFAULT_LANGUAGE || "en");
    const messages = getEmailMessages(lang);
    const brand = resolveBrand();
    const vars: Record<string, string> = {
        companyName: brand.name, userName: "", ...variables,
    };
    const say = (suffix: string): string | undefined => messages[id + suffix];
    const general = (key: string): string => fill(messages[key], vars);

    // The subject is plain text: the escaped values go back to their characters
    const subject = definition.freeText && variables.emailSubject ? variables.emailSubject
        : String(fill(say("Subject"), vars)).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&");
    const title = fill(say("Title"), vars);
    const paragraphs = [fill(say("Message"), vars), fill(say("Message2"), vars)].filter(p => p !== "");

    // The button: its link is built from the kind of the email (a "url" variable replaces it)
    let url = "";
    const safeUrl = (value: string | undefined): string => /^https?:\/\//i.test(value ?? "") ? String(value) : "";
    if (safeUrl(variables.buttonUrl)) url = safeUrl(variables.buttonUrl);
    else if (safeUrl(variables.url)) url = safeUrl(variables.url);
    else if (definition.link) url = emailLink(definition.link, variables.token ?? "");
    const buttonLabel = variables.buttonLabel ? escapeHtml(variables.buttonLabel) : fill(say("Button"), vars);

    const isNews = definition.category === "news";
    const reasonKey = say("Reason") !== undefined ? id + "Reason"
        : isNews ? "generalReasonNews" : definition.group === "security" || definition.group === "password" || definition.group === "email" ? "generalReasonSecurity" : "generalReasonAccount";
    const unsubscribeLink = isNews && variables.userId ? emailLink("unsubscribe", variables.userId) : "";

    // The body of a message of news is plain text of the sender: line breaks become paragraphs
    const body = definition.freeText && variables.emailContent
        ? String(variables.emailContent).split(/\n{2,}/).map(part => escapeHtml(part).replace(/\n/g, "<br />"))
        : paragraphs;
    const newsTitle = definition.freeText && variables.emailSubject ? escapeHtml(variables.emailSubject) : title;

    const html = renderEmailLayout({
        language: lang,
        brand,
        title: newsTitle,
        preheader: body[0] ? htmlToPlainText(body[0]).slice(0, 110) : newsTitle,
        greeting: vars.userName.trim() !== "" ? general("generalHello") : undefined,
        paragraphs: body,
        button: url !== "" && buttonLabel !== "" ? { label: buttonLabel, url } : undefined,
        fallback: general("generalFallbackLink"),
        box: definition.box && vars[definition.box] ? { label: fill(say("BoxLabel"), vars), value: escapeHtml(vars[definition.box]) } : undefined,
        securityNote: definition.securityNote || definition.group === "security" ? (say("Security") !== undefined ? fill(say("Security"), vars) : general("generalNotYou")) : undefined,
        reason: general(reasonKey),
        unsubscribe: unsubscribeLink !== "" ? { label: general("generalUnsubscribe"), url: unsubscribeLink } : undefined,
        scheme: options.scheme,
    });

    // The hidden preheader line is not part of the plain text
    const text = htmlToPlainText(html.replace(/<div style="display:none;[^>]*>[\s\S]*?<\/div>/, ""));
    return {
        id, category: definition.category, subject, html, text, url,
        headers: isNews && variables.userId ? unsubscribeHeaders(variables.userId) : undefined,
    };
}
