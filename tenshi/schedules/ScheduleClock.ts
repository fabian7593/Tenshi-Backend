import { dateFromWallTime, wallTimeOf } from "tenshi/billing/Periods";

/*
    3.1.26: when something scheduled runs: every day, some days of the week or a day of the month, at an hour of the clock of
    the person ("every day at 6 p.m." stays at 6 p.m. when their country changes the hour). Pure: no database, no "now" of its own.
*/

export const SCHEDULE_FREQUENCIES = ["daily", "weekly", "monthly"] as const;
export type ScheduleFrequency = typeof SCHEDULE_FREQUENCIES[number];

export interface ScheduleWhen {
    frequency: ScheduleFrequency;
    /** weekly: 1 (Monday) to 7 (Sunday), one or more; monthly: one day, 1 to 31 (a shorter month: its last day); daily: none */
    days: number[];
    /** "18:00" */
    time: string;
    /** The clock it is read with: an IANA name ("America/Costa_Rica") */
    timeZone: string;
}

/** "HH:MM", 00:00 to 23:59. */
export const SCHEDULE_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** A month has 31 days at most, and a weekly or monthly one comes before two of them pass. */
const DAYS_AHEAD = 63;

/** Whether the civil day [date] (a UTC midnight) is one of [when]. */
function runsOn(when: ScheduleWhen, date: Date): boolean {
    if (when.frequency === "daily") return true;
    if (when.frequency === "weekly") return when.days.includes(date.getUTCDay() || 7);
    const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    return date.getUTCDate() === Math.min(when.days[0] ?? 1, last);
}

/** The first moment of [when] after [after]. */
export function nextRun(when: ScheduleWhen, after: Date): Date {
    const [, hour, minute] = SCHEDULE_TIME.exec(when.time) ?? [];
    if (hour === undefined) throw new Error(`"${when.time}" is not an hour`);
    const today = wallTimeOf(after, when.timeZone);
    for (let ahead = 0; ahead <= DAYS_AHEAD; ahead++) {
        const day = new Date(Date.UTC(today.year, today.month, today.day + ahead));
        if (!runsOn(when, day)) continue;
        const moment = dateFromWallTime({
            year: day.getUTCFullYear(), month: day.getUTCMonth(), day: day.getUTCDate(), hour: Number(hour), minute: Number(minute), second: 0, ms: 0,
        }, when.timeZone);
        if (moment.getTime() > after.getTime()) return moment;
    }
    throw new Error(`The schedule ${JSON.stringify(when)} never runs`);
}
