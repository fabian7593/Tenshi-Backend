import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { textsFor } from "@TenshiJS/i18n/Texts";
import { companyPage } from "@TenshiJS/services/EmailServices/EmailLinks";
import { agencyPeopleAmong } from "@TenshiJS/builtin/organization/services/AgencyPrivacy";
import { SystemNotice, inEveryLanguage, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    3.2.3: somebody shared a conversation of the AI with a person: without this they would only know if the other one sends them the link. As
    Google Docs and Notion do, in the app and by email, with the button that opens it in its company. Only the people chosen by name are told,
    and once: sharing with the whole organization tells nobody. Each person turns it off in their notices (the topic "shared"). The texts are
    in tenshi/data/json/i18n/notices.<language>.json (conversationShared.*).
*/

const say = textsFor("notices");

export const CONVERSATION_SHARED_NOTICE = "AI_CONVERSATION_SHARED";
/** The longest title the notice says: the subject of an email is one line. */
const TITLE_MAX = 60;

/** {name} (who shares it; "" for a person of the agency, whose name a client does not see) and {conversation} (its title). */
export function conversationSharedNotice(name: string, title: string, conversationId: string, organizationId: string, url: string): SystemNotice {
    const short = title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1).trimEnd()}…` : title;
    return {
        code: CONVERSATION_SHARED_NOTICE, type: "GENERAL",
        texts: inEveryLanguage(language => {
            const variables = { name: name !== "" ? name : say(language, "conversationShared.someone"), conversation: short };
            return {
                subject: say(language, "conversationShared.subject", variables), message: say(language, "conversationShared.message", variables),
                // The bell already says who in the title: here, which conversation
                short: say(language, "conversationShared.short", variables), variables,
            };
        }),
        payload: { conversation_id: conversationId, organization_id: organizationId },
        ...(url !== "" ? { button: { label: inEveryLanguage(language => say(language, "button.openConversation")), url } } : {}),
    };
}

export function registerConversationSharedNotices(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("ai.conversation_shared", async (event) => {
        const rows: Array<{ name: string | null; email: string }> = await (await Database.getInstance()).query(
            "SELECT TRIM(CONCAT_WS(' ', first_name, last_name)) AS name, email FROM users WHERE id = ? LIMIT 1", [event.ownerId]);
        const agency = await agencyPeopleAmong(event.organizationId, [event.ownerId]);
        const name = agency.size > 0 ? "" : rows[0]?.name || rows[0]?.email || "";
        await noticeUsers(event.people, conversationSharedNotice(name, event.title, event.conversationId, event.organizationId,
            companyPage(`/ai/chat/${event.conversationId}`, event.organizationId)));
    }, { mode: "async", name: "notification:ai-conversation-shared" });
}
