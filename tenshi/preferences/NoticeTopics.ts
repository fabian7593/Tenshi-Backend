import type { Language } from "tenshi/i18n/Languages";
import { translate } from "tenshi/i18n/Texts";

/*
    3.2.1: the notices of Tenshi by subject, for the screen where a person chooses which ones to receive. There are about 45 codes and
    nobody wants 45 switches, so a person chooses by topic ("Payments", "Your plan"...) and by channel, as GitHub and Vercel do.

      - topicOf(code): the topic of a notice. A code no topic has (a template of the owner, WELCOME) is of "messages".
      - fixed: the channels nobody can turn off. What is about money, access or the platform always stays in the bell, so a payment that
        failed is never silenced by mistake; its email can be turned off. The emails of security cannot be turned off at all.
      - What a person chooses is kept in notification_channels, as "topic.<key>" (PreferenceRegistry.ts looks there after the code itself).

    A project adds its own:

        declareNoticeTopic({
            key: "orders", codes: ["ORDER_SHIPPED"], channels: ["email", "in_app"], fixed: [], audience: "everyone",
            texts: { en: { name: "Orders", description: "When an order ships or arrives." }, es: { ... } },
        });
*/

export type NoticeChannel = "email" | "in_app";

/** Who gets the notices of a topic: anybody, who pays (in a company, its owners and admins), or the people of the platform. */
export type NoticeAudience = "everyone" | "payers" | "payment_reviewers" | "super_admins";

export interface NoticeTopic {
    /** lower case letters, digits and _ */
    key: string;
    codes: readonly string[];
    /** The channels its notices use */
    channels: readonly NoticeChannel[];
    /** The channels nobody can turn off */
    fixed: readonly NoticeChannel[];
    audience: NoticeAudience;
    /** Only while this module is on */
    module?: string;
    /** Only with companies (TENANCY.MODE multi) */
    companies?: boolean;
    /** The name and the description of a topic of the project (the ones of Tenshi are in notices.<language>.json, "topic.<key>.name") */
    texts?: Partial<Record<Language, { name: string; description: string }>>;
}

/** The topic of every code that has none. */
export const MESSAGES_TOPIC = "messages";

const BOTH: readonly NoticeChannel[] = Object.freeze(["email", "in_app"]);
const BELL: readonly NoticeChannel[] = Object.freeze(["in_app"]);

const topics = new Map<string, NoticeTopic>();

/** The topics of Tenshi, in the order the screen shows them. */
const OWN: readonly NoticeTopic[] = [
    { key: "security", codes: [], channels: ["email"], fixed: ["email"], audience: "everyone" },
    { key: "payments", module: "billing", audience: "payers", channels: BOTH, fixed: BELL,
      codes: ["SUBSCRIPTION_PAYMENT_FAILED", "PAYMENT_METHOD_BACKUP_CHARGED", "TRANSFER_APPROVED", "TRANSFER_REJECTED", "PAYMENT_REFUNDED"] },
    { key: "plan", module: "billing", audience: "payers", channels: BOTH, fixed: BELL,
      codes: ["SUBSCRIPTION_ACTIVATED", "SUBSCRIPTION_CHANGED", "SUBSCRIPTION_CANCELED", "SUBSCRIPTION_RESUMED", "SUBSCRIPTION_ENDED", "SUBSCRIPTION_TRIAL_ENDING",
              "SUBSCRIPTION_RENEWAL_DUE", "SUBSCRIPTION_RENEWS_SOON", "SUBSCRIPTION_ENDS_SOON", "PLAN_FIT_PAUSED"] },
    { key: "credits", module: "credits", audience: "everyone", channels: BOTH, fixed: BELL,
      codes: ["CREDITS_LOW", "CREDITS_EXHAUSTED", "CREDITS_EXPIRING", "CREDITS_CAP_REACHED", "CREDITS_AUTO_PAY_FAILED"] },
    { key: "companies", module: "organizations", companies: true, audience: "everyone", channels: BOTH, fixed: BELL,
      codes: ["ORGANIZATION_ACCESS_ADDED", "ORGANIZATION_ACCESS_PAUSED", "ORGANIZATION_ACCESS_BACK", "ORGANIZATION_ACCESS_REMOVED", "ORGANIZATION_OWNER_NOW",
              "ORGANIZATION_OWNER_BEFORE", "ORGANIZATION_CLOSING_SCHEDULED", "ORGANIZATION_CLOSING_CANCELED", "ORGANIZATION_CLOSED", "ORGANIZATION_SUSPENDED",
              "ORGANIZATION_REACTIVATED", "PLAN_FIT_MEMBER_PAUSED", "CUSTOM_DOMAIN_FAILED", "CUSTOM_DOMAIN_RECOVERED"] },
    { key: "schedules", module: "schedules", audience: "everyone", channels: BOTH, fixed: [],
      codes: ["SCHEDULE_DONE", "SCHEDULE_WAITING", "SCHEDULE_FAILED", "SCHEDULE_OFF"] },
    { key: "shared", module: "ai", companies: true, audience: "everyone", channels: BOTH, fixed: [], codes: ["AI_CONVERSATION_SHARED"] },
    { key: "platform_payments", module: "payments", audience: "payment_reviewers", channels: BOTH, fixed: BELL, codes: ["TRANSFER_TO_REVIEW", "PAYMENT_NEEDS_ATTENTION"] },
    { key: "platform_ai", module: "ai", audience: "super_admins", channels: BOTH, fixed: BELL, codes: ["AI_MODEL_BLOCKED", "AI_PROVIDER_REFUSED"] },
    { key: MESSAGES_TOPIC, codes: [], channels: BOTH, fixed: [], audience: "everyone" },
];

/** Adds a topic of the project (or replaces one). A code belongs to the last topic that has it. */
export function declareNoticeTopic(topic: NoticeTopic): void {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(topic?.key ?? "")) {
        throw new Error("The key of a topic must be lower case letters, digits and _ (starting with a letter, at most 40)");
    }
    topics.set(topic.key, Object.freeze({ ...topic }));
}

for (const topic of OWN) declareNoticeTopic(topic);

/** Every topic: the ones of Tenshi and, before the messages, the ones of the project. */
export function noticeTopics(): NoticeTopic[] {
    const all = [...topics.values()];
    return [...all.filter(topic => topic.key !== MESSAGES_TOPIC), ...all.filter(topic => topic.key === MESSAGES_TOPIC)];
}

/** The topic of the notice [code] ("messages" when no topic has it). */
export function topicOf(code: string): NoticeTopic {
    const own = [...topics.values()].reverse().find(topic => topic.codes.includes(code));
    return own ?? topics.get(MESSAGES_TOPIC) as NoticeTopic;
}

/** Where notification_channels keeps what a person chose for [topic]. */
export function topicKey(topic: Pick<NoticeTopic, "key">): string {
    return `topic.${topic.key}`;
}

/** The name and the description of [topic] for who reads [language]. */
export function topicText(topic: NoticeTopic, language: Language): { name: string; description: string } {
    const own = topic.texts?.[language] ?? topic.texts?.en;
    if (own) return own;
    return { name: translate(language, "notices", `topic.${topic.key}.name`), description: translate(language, "notices", `topic.${topic.key}.description`) };
}
