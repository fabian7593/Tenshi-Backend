import { textsFor } from "@TenshiJS/i18n/Texts";
import { EventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { isSuperAdminRole } from "@TenshiJS/rbac/SuperAdmin";
import { declareSystemNotice } from "@TenshiJS/builtin/notification/utils/NoticeTexts";
import { SystemNotice, inEveryLanguage, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";
import { billingRecipients } from "@TenshiJS/builtin/notification/subscribers/BillingNotices";
import { companyPage } from "@TenshiJS/services/EmailServices/EmailLinks";
import { WebhookEndpointRepository } from "@TenshiJS/webhooks/WebhookEndpointRepository";

/*
    Phase 4: a destination of the webhooks that kept failing paused by itself (WEBHOOKS.PAUSE_AFTER_FAILURES). Who manages it is told,
    in the app and by email: the owners and admins of its company, else the person who created it. The address is not in the text
    (an email travels outside): only its description or its host.
*/

const say = textsFor("webhooks");

export const WEBHOOK_PAUSED_NOTICE = "WEBHOOK_PAUSED";

/** The page of the destinations: the one of the company, of the platform, or of the account. */
function pageOf(organizationId: string | null, platform: boolean): string {
    if (organizationId !== null) return companyPage("/org/webhooks", organizationId);
    return companyPage(platform ? "/platform/webhooks" : "/account/webhooks", null);
}

/** How the notice names a destination: its description, else the host of its address. */
export function destinationName(endpoint: { description: string | null; url: string }): string {
    if (endpoint.description) return endpoint.description.slice(0, 80);
    try {
        return new URL(endpoint.url).host;
    } catch {
        return "";
    }
}

function notice(destination: string, count: number, organizationId: string | null, platform: boolean): SystemNotice {
    return {
        code: WEBHOOK_PAUSED_NOTICE, type: "SYSTEM",
        texts: inEveryLanguage(language => {
            const variables = { destination, count: String(count) };
            return { subject: say(language, "notice.paused.subject", variables), message: say(language, "notice.paused.message", variables),
                     short: say(language, "notice.paused.short", variables), variables };
        }),
        payload: { destination, failures: count },
        button: { label: inEveryLanguage(language => say(language, "notice.paused.button")), url: pageOf(organizationId, platform) },
    };
}

/** Tells who manages the destination that paused itself. Never throws (noticeUsers does not). */
export async function tellPaused(event: TenshiEventMap["webhook.endpoint_paused"],
                                 endpoints: WebhookEndpointRepository = new WebhookEndpointRepository()): Promise<void> {
    const endpoint = await endpoints.findEndpoint(event.endpointId);
    if (!endpoint) return;
    const platform = event.organizationId === null && isSuperAdminRole(await endpoints.roleOf(event.userId));
    const recipients = await billingRecipients(event.userId, event.organizationId);
    await noticeUsers(recipients, notice(destinationName(endpoint), event.failures, event.organizationId, platform));
}

/** The notice goes when the event happens. */
export function subscribeWebhookNotices(bus: Pick<EventBus<TenshiEventMap>, "on">): void {
    bus.on("webhook.endpoint_paused", async (event) => { await tellPaused(event); }, { name: "webhooks:paused-notice" });
}

/** The owner of the SaaS can write this text their way (the editor of the notices). */
export function declareWebhookNotices(): void {
    declareSystemNotice(WEBHOOK_PAUSED_NOTICE, () => notice("Orders spreadsheet", 20, null, false));
}
