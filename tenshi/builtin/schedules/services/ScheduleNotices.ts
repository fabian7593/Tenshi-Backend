import { textsFor } from "@TenshiJS/i18n/Texts";
import { ORGANIZATION_SPACE_PREFIX } from "@TenshiJS/ai/rag/RagSpace";
import { declareSystemNotice } from "@TenshiJS/builtin/notification/utils/NoticeTexts";
import { SystemNotice, inEveryLanguage, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";
import { ScheduleFile, ScheduleOutcome, ScheduleReason } from "@TenshiJS/schedules/ScheduleKinds";
import { companyPage } from "@TenshiJS/services/EmailServices/EmailLinks";
import type { ScheduleRow } from "@TenshiJS/builtin/schedules/services/ScheduleStore";

/*
    3.1.26: what the person is told of their schedules: it is ready, it waits for their approval, it could not run, or Tenshi turned
    it off. Always in the app; by email too when they asked for it. What the AI wrote is never in the text: an email travels
    outside, and the page checks who opens it.
*/

const say = textsFor("notices");

export const SCHEDULE_NOTICES = Object.freeze({ DONE: "SCHEDULE_DONE", WAITING: "SCHEDULE_WAITING", FAILED: "SCHEDULE_FAILED", OFF: "SCHEDULE_OFF" });

type Told = Pick<ScheduleRow, "space" | "user_id" | "title" | "email">;

/** The page where the person sees their schedules. */
const SCHEDULES_PAGE = "/schedules";

function notice(schedule: Told, code: string, key: string, page: string, more: { reason?: ScheduleReason; file?: ScheduleFile | null } = {}): SystemNotice {
    const organizationId = schedule.space.startsWith(ORGANIZATION_SPACE_PREFIX) ? schedule.space.slice(ORGANIZATION_SPACE_PREFIX.length) : null;
    const file = more.file ?? null;
    return {
        code, type: "GENERAL",
        texts: inEveryLanguage(language => {
            const variables = { what: schedule.title, ...(more.reason === undefined ? {} : { why: say(language, `schedule.why.${more.reason}`) }) };
            const [message, short] = file === null ? ["message", "short"] : ["file", "fileShort"];
            return { subject: say(language, `${key}.subject`, variables), message: say(language, `${key}.${message}`, variables), short: say(language, `${key}.${short}`, variables), variables };
        }),
        payload: { schedule: schedule.title, ...(more.reason === undefined ? {} : { reason: more.reason }) },
        button: { label: inEveryLanguage(language => say(language, "schedule.open")), url: companyPage(page, organizationId) },
        email: Boolean(Number(schedule.email)),
        ...(file === null ? {} : { attachments: [file] }),
    };
}

/** It ran: ready, or waiting for the approval of the person. */
export async function tellDone(schedule: Told, outcome: ScheduleOutcome): Promise<void> {
    const waiting = outcome.status === "waiting";
    await noticeUsers([schedule.user_id], notice(schedule, waiting ? SCHEDULE_NOTICES.WAITING : SCHEDULE_NOTICES.DONE, waiting ? "schedule.waiting" : "schedule.done",
        outcome.link, { file: outcome.file }));
}

/** It could not run, and whether it was turned off for it. */
export async function tellStopped(schedule: Told, reason: ScheduleReason, off: boolean): Promise<void> {
    await noticeUsers([schedule.user_id], notice(schedule, off ? SCHEDULE_NOTICES.OFF : SCHEDULE_NOTICES.FAILED, off ? "schedule.off" : "schedule.failed", SCHEDULES_PAGE, { reason }));
}

/** The owner of the SaaS can write these texts their way (the editor of the notices). */
export function declareScheduleNotices(): void {
    const sample: Told = { space: "platform", user_id: "", title: "Team this week", email: true };
    declareSystemNotice(SCHEDULE_NOTICES.DONE, () => notice(sample, SCHEDULE_NOTICES.DONE, "schedule.done", SCHEDULES_PAGE));
    declareSystemNotice(SCHEDULE_NOTICES.WAITING, () => notice(sample, SCHEDULE_NOTICES.WAITING, "schedule.waiting", SCHEDULES_PAGE));
    declareSystemNotice(SCHEDULE_NOTICES.FAILED, () => notice(sample, SCHEDULE_NOTICES.FAILED, "schedule.failed", SCHEDULES_PAGE, { reason: "cap" }));
    declareSystemNotice(SCHEDULE_NOTICES.OFF, () => notice(sample, SCHEDULE_NOTICES.OFF, "schedule.off", SCHEDULES_PAGE, { reason: "not_available" }));
}
