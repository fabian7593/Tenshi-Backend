import { config } from "@TenshiJS/index";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { EventBus, eventBus } from "@TenshiJS/events/EventBus";
import { TenshiEventMap } from "@TenshiJS/events/TenshiEvents";
import { textsFor } from "@TenshiJS/i18n/Texts";
import { SystemNotice, inEveryLanguage, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    3.1.2 "never at a loss": when a model is blocked to keep the margin (its provider raised its
    price, a cheaper pack lowered the value of a credit, it has no price...), the super admins are
    told (notice and email, in their language): which model, why, and what to do. The calls to it
    answer 503 until it is fixed. Each process tells a block once. The texts are in
    tenshi/data/json/i18n/notices.<language>.json (marginBlocked.*).
*/

const say = textsFor("notices");

export const AI_MARGIN_NOTICES = Object.freeze({ MODEL_BLOCKED: "AI_MODEL_BLOCKED" });

/** The active super admins (the role of SERVER.SUPER_ADMIN_ROLE or the system role super_admin). */
async function superAdminIds(): Promise<string[]> {
    const dataSource = await Database.getInstance();
    const rows: Array<{ id: string }> = await dataSource.query(
        "SELECT u.id FROM users u LEFT JOIN roles r ON r.code = u.role_code AND r.is_deleted = 0 " +
        "WHERE (u.role_code = ? OR r.system_key = 'super_admin') AND u.account_status = 'active' AND u.is_deleted = 0",
        [config.SERVER.SUPER_ADMIN_ROLE]);
    return rows.map(row => String(row.id));
}

/** The notice of a blocked model: which one, why and what fixes it. */
export function modelBlockedNotice(provider: string, model: string, reason: string, marginPercent: number | null): SystemNotice {
    const name = `${provider}/${model}`;
    const margin = marginPercent === null ? "?" : String(marginPercent);
    return {
        code: AI_MARGIN_NOTICES.MODEL_BLOCKED, type: "SYSTEM",
        texts: inEveryLanguage(language => ({
            subject: say(language, "marginBlocked.subject", { model: name }),
            message: say(language, `marginBlocked.${reason}`, { model: name, margin, minimum: String(config.AI.MARGIN.MIN_PERCENT) }),
            variables: { model: name, reason, margin },
        })),
        payload: { provider, model, reason, margin_percent: marginPercent },
    };
}

export function registerAiMarginNotices(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("ai.model_blocked", async (event) => {
        await noticeUsers(await superAdminIds(), modelBlockedNotice(event.provider, event.model, event.reason, event.marginPercent));
    }, { mode: "async", name: "notification:ai-model-blocked" });
}
