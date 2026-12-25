import { config } from "@TenshiJS/index";
import { RuleError } from "@TenshiJS/errors/RuleError";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { Language } from "@TenshiJS/i18n/Languages";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { PreferenceService } from "@TenshiJS/preferences/PreferenceService";
import { channelAllowed } from "@TenshiJS/preferences/PreferenceRegistry";
import { MESSAGES_TOPIC, NoticeChannel, NoticeTopic, noticeTopics, topicKey, topicText } from "@TenshiJS/preferences/NoticeTopics";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { ownerRoleCode } from "@TenshiJS/rbac/RoleGuard";
import { platformPeopleWith, superAdminIds } from "@TenshiJS/builtin/notification/utils/PlatformPeople";

/*
    3.2.1: which notices a person receives, by topic and channel (NoticeTopics.ts). It is the same preference as notification_channels of
    GET /me/preferences, read and written the way a screen needs it: only the topics that may reach this person, with their names.
*/

/** One channel of a topic: whether it is on, and whether nobody can turn it off. null: its notices never use it. */
export type ChannelChoice = { on: boolean; fixed: boolean } | null;

export interface TopicChoice {
    key: string;
    name: string;
    description: string;
    email: ChannelChoice;
    in_app: ChannelChoice;
}

/** A topic this person does not have, a channel that cannot be turned off, or a body that is not one. */
export class NoticeChoiceError extends RuleError<"invalid"> {}

export const NOTICE_CHOICE_RULES: RuleTable = { errorClass: NoticeChoiceError, codes: {}, otherwise: ConstStatusJson.VALIDATIONS };

const CHANNELS: readonly NoticeChannel[] = ["email", "in_app"];

type Stored = Record<string, string[]>;

/** Whether [userId] pays somewhere: without companies, everybody but the platform; with them, the owners and admins of one (as billingMembersOf). */
async function paysSomewhere(userId: string): Promise<boolean> {
    if (!isMultiTenant()) return !(await superAdminIds()).includes(userId);
    const rows: unknown[] = await (await Database.getInstance()).query(
        "SELECT 1 FROM organization_members WHERE user_id = ? AND status = 'active' AND is_deleted = 0 AND role_code IN (?, ?) LIMIT 1",
        [userId, ownerRoleCode(), config.ROLES.ADMIN_ROLE]);
    return rows.length > 0;
}

/** Whether the notices of [topic] may reach [userId]. */
async function reaches(topic: NoticeTopic, userId: string): Promise<boolean> {
    if (topic.module !== undefined && !moduleRegistry.isActive(topic.module)) return false;
    if (topic.companies === true && !isMultiTenant()) return false;
    switch (topic.audience) {
        case "payers": return paysSomewhere(userId);
        case "payment_reviewers": return (await platformPeopleWith("payment.update")).includes(userId);
        case "super_admins": return (await superAdminIds()).includes(userId);
        default: return true;
    }
}

export class NoticeChoiceService {
    constructor(private readonly preferences: PreferenceService = new PreferenceService()) {}

    /** The topics that may reach [userId], with what they chose, in [language]. */
    async list(userId: string, language: Language): Promise<TopicChoice[]> {
        const stored = await this.stored(userId);
        // Without the module preferences there is nowhere to keep a choice: every channel is shown as fixed
        const kept = moduleRegistry.isActive("preferences");
        return (await this.topicsOf(userId)).map(topic => {
            const choice = (channel: NoticeChannel): ChannelChoice => topic.channels.includes(channel)
                ? { on: isOn(topic, stored, channel), fixed: !kept || topic.fixed.includes(channel) } : null;
            return { key: topic.key, ...topicText(topic, language), email: choice("email"), in_app: choice("in_app") };
        });
    }

    /** Saves [changes] ({ payments: { email: false } }): only what is sent changes, and all of it or nothing. */
    async save(userId: string, changes: unknown): Promise<void> {
        const wanted = asRecord(changes);
        if (wanted === null || Object.keys(wanted).length === 0) throw new NoticeChoiceError("invalid", 'Send the topics to change: { "topics": { "payments": { "email": false } } }');
        if (!moduleRegistry.isActive("preferences")) throw new NoticeChoiceError("invalid", "This application does not keep the choices of each person (module preferences)");
        const mine = new Map((await this.topicsOf(userId)).map(topic => [topic.key, topic]));
        const stored = { ...await this.stored(userId) };
        for (const [key, value] of Object.entries(wanted)) {
            const topic = mine.get(key);
            if (topic === undefined) throw new NoticeChoiceError("invalid", `"${key.slice(0, 40)}" is not one of your topics: GET /me/notices lists them`);
            const channels = this.channelsAfter(topic, stored, value);
            // What the screen says wins over what was said code by code before
            for (const code of topic.codes) delete stored[code];
            stored[topicKey(topic)] = channels;
        }
        await this.preferences.update(userId, { notification_channels: stored });
    }

    /** The channels [topic] has once [value] ({ email?, in_app? }) is applied. */
    private channelsAfter(topic: NoticeTopic, stored: Stored, value: unknown): string[] {
        const change = asRecord(value);
        const known = change !== null && Object.keys(change).length > 0 && Object.entries(change).every(([name, on]) =>
            (topic.channels as readonly string[]).includes(name) && typeof on === "boolean");
        if (change === null || !known) throw new NoticeChoiceError("invalid", `${topic.key}: send ${topic.channels.join(" or ")} with true or false`);
        const locked = topic.fixed.find(channel => change[channel] === false);
        if (locked !== undefined) throw new NoticeChoiceError("invalid", `${topic.key}: ${locked} cannot be turned off`);
        return CHANNELS.filter(channel => topic.channels.includes(channel) && (change[channel] ?? isOn(topic, stored, channel)) === true);
    }

    private async topicsOf(userId: string): Promise<NoticeTopic[]> {
        const all = noticeTopics();
        const mine = await Promise.all(all.map(topic => reaches(topic, userId)));
        return all.filter((_topic, index) => mine[index]);
    }

    private async stored(userId: string): Promise<Stored> {
        return (await this.preferences.getAll(userId)).notification_channels as Stored;
    }
}

/** Whether at least one notice of [topic] uses [channel]. */
function isOn(topic: NoticeTopic, stored: Stored, channel: NoticeChannel): boolean {
    if (topic.fixed.includes(channel)) return true;
    // A code nobody declared stands for the messages, which have no codes of their own
    const codes = topic.codes.length > 0 ? topic.codes : [`${MESSAGES_TOPIC}.any`];
    return codes.some(code => channelAllowed(stored, code, channel));
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
