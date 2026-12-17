import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { textsFor } from "@TenshiJS/i18n/Texts";
import { superAdminIds } from "@TenshiJS/builtin/notification/utils/PlatformPeople";
import { SystemNotice, inEveryLanguage, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    3.1.27: the provider of AI refused the key of the platform, or says its account has no money left (ai.provider_refused,
    tenshi/ai/http/ProviderRefusal.ts). The AI of every customer that uses it stops, and only the platform can fix it: the super admins are told,
    once a day while it lasts. The texts are in tenshi/data/json/i18n/notices.<language>.json (aiProvider.*); the key itself is never in them.
*/

const say = textsFor("notices");

export const AI_PROVIDER_NOTICES = Object.freeze({ REFUSED: "AI_PROVIDER_REFUSED" });

/** The notice of a provider that refused the platform: which one, why and what to do. */
export function providerRefusedNotice(provider: string, reason: "key" | "balance", status: number): SystemNotice {
    return {
        code: AI_PROVIDER_NOTICES.REFUSED, type: "SYSTEM",
        texts: inEveryLanguage(language => {
            const variables = { provider, status: String(status) };
            return { subject: say(language, "aiProvider.subject", variables), message: say(language, `aiProvider.${reason}`, variables), variables };
        }),
        payload: { provider, reason, status },
    };
}

export function registerAiProviderNotices(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("ai.provider_refused", async (event) => {
        await noticeUsers(await superAdminIds(), providerRefusedNotice(event.provider, event.reason, event.status));
    }, { mode: "async", name: "notification:ai-provider-refused" });
}
