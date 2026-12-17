import { config } from "@TenshiJS/index";
import { isTimeZone } from "@TenshiJS/config/ConfigManager";
import { SCHEDULE_FREQUENCIES, SCHEDULE_TIME, ScheduleFrequency, ScheduleWhen } from "@TenshiJS/schedules/ScheduleClock";
import { ScheduleError } from "@TenshiJS/builtin/schedules/utils/ScheduleErrors";

/* 3.1.26: what the routes of the schedules read. What it runs (target and options) is checked by its kind (ScheduleKinds). */

export interface ScheduleInput {
    kind: string;
    targetId: string;
    options: Record<string, unknown>;
    when: ScheduleWhen;
    /** null: not sent (AI.AGENTS.DEFAULT_MAX_CREDITS) */
    maxCredits: number | null;
    email: boolean;
}

const TARGET_CHARS = 120;

function missingOr(value: unknown): "required" | "invalid" {
    return value === undefined || value === null || value === "" ? "required" : "invalid";
}

function readName(value: unknown, field: string, max: number): string {
    const text = typeof value === "number" ? String(value) : value;
    if (typeof text !== "string" || text.trim() === "" || text.length > max) throw ScheduleError.invalid(`"${field}" is not valid`, field, missingOr(value));
    return text.trim();
}

/** The days of [frequency]: some of the week (1 to 7), one of the month (1 to 31), or none. */
function readDays(value: unknown, frequency: ScheduleFrequency): number[] {
    if (frequency === "daily") return [];
    const last = frequency === "weekly" ? 7 : 31;
    const list = Array.isArray(value) ? value : [];
    const fits = list.length > 0 && (frequency === "weekly" || list.length === 1) && list.every(day => Number.isInteger(day) && day >= 1 && day <= last);
    if (!fits) {
        throw ScheduleError.invalid(frequency === "weekly" ? '"days" must have one or more days, from 1 (Monday) to 7 (Sunday)' : '"days" must have one day, from 1 to 31',
            "days", list.length === 0 ? "required" : "invalid");
    }
    return [...new Set(list as number[])].sort((a, b) => a - b);
}

/** The body of POST /schedules and PUT /schedules/:id. */
export function readScheduleInput(body: any): ScheduleInput {
    const frequency = body?.frequency;
    if (!(SCHEDULE_FREQUENCIES as readonly unknown[]).includes(frequency)) {
        throw ScheduleError.invalid(`"frequency" must be one of: ${SCHEDULE_FREQUENCIES.join(", ")}`, "frequency", missingOr(frequency));
    }
    const time = body?.time;
    if (typeof time !== "string" || !SCHEDULE_TIME.test(time)) throw ScheduleError.invalid('"time" must be an hour like "18:00"', "time", missingOr(time));
    const timeZone = body?.time_zone;
    if (typeof timeZone !== "string" || timeZone.length > 64 || !isTimeZone(timeZone)) {
        throw ScheduleError.invalid('"time_zone" must be a time zone like "America/Costa_Rica"', "time_zone", missingOr(timeZone));
    }
    const options = body?.options ?? {};
    if (typeof options !== "object" || Array.isArray(options)) throw ScheduleError.invalid('"options" must be an object', "options", "invalid");
    const maxCredits = body?.max_credits ?? null;
    const most = config.AI.AGENTS.MAX_CREDITS;
    if (maxCredits !== null && (!Number.isInteger(maxCredits) || maxCredits < 1 || maxCredits > most)) {
        throw ScheduleError.invalid(`"max_credits" must be a whole number from 1 to ${most}`, "max_credits", "invalid", { max: most });
    }
    if (body?.email !== undefined && typeof body.email !== "boolean") throw ScheduleError.invalid('"email" must be true or false', "email", "invalid");
    return {
        kind: readName(body?.kind, "kind", 30),
        targetId: readName(body?.target_id, "target_id", TARGET_CHARS),
        options: options as Record<string, unknown>,
        when: { frequency, days: readDays(body?.days, frequency), time, timeZone },
        maxCredits,
        email: body?.email !== false,
    };
}
