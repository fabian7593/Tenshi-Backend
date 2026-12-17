import { addInterval, dateFromWallTime, wallTimeOf } from "tenshi/billing/Periods";

/*
    3.1.25: the periods of the reports and the days of a chart, on the clock of one time zone (REPORTS.TIMEZONE). The
    database keeps its dates on the clock of the server: a day of the report is found by moving each date from one clock to
    the other, also when one of them changes its hour in the middle of the period (shiftOf).
*/

export const REPORT_PERIODS = ["today", "yesterday", "this_week", "last_week", "last_7_days", "last_30_days", "this_month", "last_month", "last_12_months",
    "this_year", "last_year", "all", "custom"] as const;
/** The most of each unit in "the last ... days": beyond it, "all" says the same. */
export const ROLLING_UNITS = { days: 999, weeks: 260, months: 120, years: 20 } as const;
export type RollingUnit = keyof typeof ROLLING_UNITS;
/** "last_45_days", "last_3_months": any number of them, always counted up to today. last_7_days is one of them. */
export type ReportPeriod = typeof REPORT_PERIODS[number] | `last_${number}_${RollingUnit}`;

const ROLLING = /^last_([1-9]\d{0,2})_(day|week|month|year)s?$/;

/** How many of which unit [period] looks back ("last_45_days"), or null when it is not one of those. */
export function rollingOf(period: string): { count: number; unit: RollingUnit } | null {
    const match = ROLLING.exec(period);
    if (match === null) return null;
    const unit = `${match[2]}s` as RollingUnit;
    return Number(match[1]) <= ROLLING_UNITS[unit] ? { count: Number(match[1]), unit } : null;
}

/** [text] as a period: one of the list or "last_45_days", or null. */
export function periodOf(text: string): ReportPeriod | null {
    const listed = REPORT_PERIODS.find(item => item === text);
    if (listed !== undefined) return listed;
    const rolling = rollingOf(text);
    return rolling === null ? null : `last_${rolling.count}_${rolling.unit}`;
}

/** What a period may be, for the message of a refusal and for who reads the API. */
export const PERIODS_TEXT = `${REPORT_PERIODS.join(", ")}, or last_<number>_<days|weeks|months|years> such as last_45_days`;
export const REPORT_GRAINS = ["day", "week", "month", "year"] as const;
export type ReportGrain = typeof REPORT_GRAINS[number];

/** From [from] (included) to [to] (not included); null: without that end. */
export interface DateRange {
    from: Date | null;
    to: Date | null;
}

/** The start of the day of [date] in [zone], [days] days away. */
function dayStart(date: Date, zone: string, days: number = 0): Date {
    const wall = wallTimeOf(date, zone);
    const day = new Date(Date.UTC(wall.year, wall.month, wall.day + days));
    return dateFromWallTime({ year: day.getUTCFullYear(), month: day.getUTCMonth(), day: day.getUTCDate(), hour: 0, minute: 0, second: 0, ms: 0 }, zone);
}

/** The first day of the month of [date] in [zone], [months] months away. */
function monthStart(date: Date, zone: string, months: number = 0): Date {
    const wall = wallTimeOf(date, zone);
    const first = new Date(Date.UTC(wall.year, wall.month + months, 1));
    return dateFromWallTime({ year: first.getUTCFullYear(), month: first.getUTCMonth(), day: 1, hour: 0, minute: 0, second: 0, ms: 0 }, zone);
}

/** The Monday of the week of [date] in [zone], [weeks] weeks away. */
function weekStart(date: Date, zone: string, weeks: number = 0): Date {
    const wall = wallTimeOf(date, zone);
    const sinceMonday = (new Date(Date.UTC(wall.year, wall.month, wall.day)).getUTCDay() + 6) % 7;
    return dayStart(date, zone, weeks * 7 - sinceMonday);
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "2026-12-15" as the start of that day in [zone], or null when it is not a day of the calendar. */
export function dayOf(text: string, zone: string): Date | null {
    const match = DAY.exec(text.trim());
    if (match === null) return null;
    const [year, month, day] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])];
    const check = new Date(Date.UTC(year, month, day));
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month || check.getUTCDate() !== day) return null;
    return dateFromWallTime({ year, month, day, hour: 0, minute: 0, second: 0, ms: 0 }, zone);
}

/**
 * The last [count] days, weeks, months or years, with the one of today among them: "the last 3 months" in December are October,
 * November and December so far, three points of a chart by month.
 */
function rollingStart({ count, unit }: { count: number; unit: RollingUnit }, now: Date, zone: string): Date {
    if (unit === "days") return dayStart(now, zone, 1 - count);
    if (unit === "weeks") return weekStart(now, zone, 1 - count);
    return monthStart(now, zone, unit === "months" ? 1 - count : -wallTimeOf(now, zone).month - 12 * (count - 1));
}

/** The range of [period] seen at [now]: the ones still going on end tomorrow, so today is whole. */
export function rangeOf(period: ReportPeriod, now: Date, zone: string, custom: { from: string | null; to: string | null } = { from: null, to: null }): DateRange {
    const tomorrow = dayStart(now, zone, 1);
    const rolling = rollingOf(period);
    if (rolling !== null) return { from: rollingStart(rolling, now, zone), to: tomorrow };
    switch (period) {
        case "today": return { from: dayStart(now, zone), to: tomorrow };
        case "yesterday": return { from: dayStart(now, zone, -1), to: dayStart(now, zone) };
        case "this_week": return { from: weekStart(now, zone), to: tomorrow };
        case "last_week": return { from: weekStart(now, zone, -1), to: weekStart(now, zone) };
        case "this_month": return { from: monthStart(now, zone), to: tomorrow };
        case "last_month": return { from: monthStart(now, zone, -1), to: monthStart(now, zone) };
        case "this_year": return { from: monthStart(now, zone, -wallTimeOf(now, zone).month), to: tomorrow };
        case "last_year": {
            const month = wallTimeOf(now, zone).month;
            return { from: monthStart(now, zone, -month - 12), to: monthStart(now, zone, -month) };
        }
        case "custom": {
            const last = custom.to === null ? null : dayOf(custom.to, zone);
            return { from: custom.from === null ? null : dayOf(custom.from, zone), to: last === null ? null : dayStart(last, zone, 1) };
        }
        default: return { from: null, to: null };
    }
}

/** The period just before [range], to compare with: the same days of the week, the month or the year before, or the same length. */
export function previousRange(period: ReportPeriod, range: DateRange, zone: string): DateRange | null {
    if (range.from === null || range.to === null) return null;
    const rolling = rollingOf(period);
    const months = period === "this_month" || period === "last_month" ? 1 : period === "this_year" || period === "last_year" ? 12
        : rolling?.unit === "months" ? rolling.count : rolling?.unit === "years" ? rolling.count * 12 : 0;
    if (months > 0) {
        const from = addInterval(range.from, "month", -months, zone);
        const to = addInterval(range.to, "month", -months, zone);
        return { from, to: to > range.from ? range.from : to };
    }
    const weeks = period === "this_week" ? 1 : rolling?.unit === "weeks" ? rolling.count : 0;
    if (weeks > 0) return { from: dayStart(range.from, zone, -7 * weeks), to: dayStart(range.to, zone, -7 * weeks) };
    const days = Math.round((range.to.getTime() - range.from.getTime()) / 86_400_000);
    return { from: dayStart(range.from, zone, -days), to: range.from };
}

const two = (value: number) => String(value).padStart(2, "0");

/** The name of the bucket of [date]: "2026-12-15" (a day, or the Monday of its week), "2026-12" or "2026". */
export function bucketOf(date: Date, grain: ReportGrain, zone: string): string {
    const wall = wallTimeOf(date, zone);
    if (grain === "year") return String(wall.year);
    if (grain === "month") return `${wall.year}-${two(wall.month + 1)}`;
    const back = grain === "week" ? (new Date(Date.UTC(wall.year, wall.month, wall.day)).getUTCDay() + 6) % 7 : 0;
    const day = new Date(Date.UTC(wall.year, wall.month, wall.day - back));
    return `${day.getUTCFullYear()}-${two(day.getUTCMonth() + 1)}-${two(day.getUTCDate())}`;
}

/** The bucket after [bucket]. */
function nextBucket(bucket: string, grain: ReportGrain): string {
    const [year, month = 1, day = 1] = bucket.split("-").map(Number);
    if (grain === "year") return String(year + 1);
    const next = grain === "month" ? new Date(Date.UTC(year, month, 1)) : new Date(Date.UTC(year, month - 1, day + (grain === "week" ? 7 : 1)));
    const text = `${next.getUTCFullYear()}-${two(next.getUTCMonth() + 1)}`;
    return grain === "month" ? text : `${text}-${two(next.getUTCDate())}`;
}

/** Every bucket from [first] to [last], both included (at most [max]: more are not filled). */
export function bucketsBetween(first: string, last: string, grain: ReportGrain, max: number): string[] | null {
    const buckets: string[] = [];
    for (let bucket = first; bucket <= last; bucket = nextBucket(bucket, grain)) {
        if (buckets.length >= max) return null;
        buckets.push(bucket);
    }
    return buckets;
}

/** The minutes a clock in [zone] is ahead of UTC at [date]. */
function offsetOf(date: Date, zone: string): number {
    const wall = wallTimeOf(date, zone);
    return Math.round((Date.UTC(wall.year, wall.month, wall.day, wall.hour, wall.minute, wall.second) - Math.floor(date.getTime() / 1000) * 1000) / 60_000);
}

/** How many minutes the dates of the database move to be read in the zone of the report: [minutes] until [before] (null: to the end). */
export interface ClockShift {
    before: Date | null;
    minutes: number;
}

const FORTNIGHT = 14 * 86_400_000;
/** Before this there is nothing worth a change of hour */
const OLDEST = Date.UTC(2015, 0, 1);

/**
 * The shifts from the clock of the server ([serverZone]) to [zone] along [range]: one, or one more per change of hour of
 * either of them inside it.
 */
export function shiftOf(range: DateRange, zone: string, serverZone: string, now: Date): ClockShift[] {
    const start = range.from?.getTime() ?? OLDEST;
    const end = Math.max(start, range.to?.getTime() ?? now.getTime());
    const delta = (time: number) => offsetOf(new Date(time), zone) - offsetOf(new Date(time), serverZone);
    const shifts: ClockShift[] = [];
    let current = delta(start);
    for (let at = start; at < end;) {
        const next = Math.min(at + FORTNIGHT, end);
        const after = delta(next);
        if (after !== current) {
            // The exact minute of the change, between the two
            let low = at;
            let high = next;
            while (high - low > 60_000) {
                const middle = low + Math.floor((high - low) / 2);
                if (delta(middle) === current) low = middle;
                else high = middle;
            }
            shifts.push({ before: new Date(Math.floor(high / 60_000) * 60_000), minutes: current });
            current = after;
        }
        at = next;
    }
    return [...shifts, { before: null, minutes: current }];
}
