/*
    The calendar of billing and quotas, always in UTC (the same answer on every server):

      quota periods   day    "2026-11-24"   resets at 00:00 UTC of the next day
                      week   "2026-W48"     ISO week: resets on Monday 00:00 UTC
                      month  "2026-11"      resets on the 1st at 00:00 UTC
                      lifetime  "all"       never resets
      plan intervals  month / year          a period ends the same day of the next month / year
                                            (the 31st becomes the last day of a shorter month)
*/

export type QuotaPeriod = "day" | "week" | "month" | "lifetime";

/** The period of a metric, from the end of its name: "_per_day", "_per_week", "_per_month" (else lifetime). */
export function metricPeriod(metric: string): QuotaPeriod {
    if (/_per_day$/.test(metric)) return "day";
    if (/_per_week$/.test(metric)) return "week";
    if (/_per_month$/.test(metric)) return "month";
    return "lifetime";
}

const pad = (value: number, size: number = 2) => String(value).padStart(size, "0");

/** The ISO 8601 week of [date]: its year (may differ from the calendar year) and number (1-53). */
export function isoWeek(date: Date): { year: number; week: number } {
    // The Thursday of the same week decides the year of the week (ISO 8601)
    const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    const weekday = day.getUTCDay() || 7;
    day.setUTCDate(day.getUTCDate() + 4 - weekday);
    const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
    return { year: day.getUTCFullYear(), week: Math.ceil(((day.getTime() - yearStart) / 86_400_000 + 1) / 7) };
}

/** The key of the period that contains [date] ("2026-W48"...). */
export function periodKey(period: QuotaPeriod, date: Date = new Date()): string {
    switch (period) {
        case "day":
            return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
        case "week": {
            const { year, week } = isoWeek(date);
            return `${year}-W${pad(week)}`;
        }
        case "month":
            return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}`;
        default:
            return "all";
    }
}

/** When the period that contains [date] ends (the next one starts), or null for lifetime. */
export function periodResetsAt(period: QuotaPeriod, date: Date = new Date()): Date | null {
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth();
    const day = date.getUTCDate();
    switch (period) {
        case "day":
            return new Date(Date.UTC(year, month, day + 1));
        case "week": {
            const weekday = date.getUTCDay() || 7;
            return new Date(Date.UTC(year, month, day + 8 - weekday));
        }
        case "month":
            return new Date(Date.UTC(year, month + 1, 1));
        default:
            return null;
    }
}

/** The unit of a billing period (a price of a plan). */
export type BillingInterval = "day" | "week" | "month" | "year";

/** The wall clock of [date] in [timeZone]: year, month (0-11), day, hours, minutes, seconds, milliseconds. */
export interface WallTime { year: number; month: number; day: number; hour: number; minute: number; second: number; ms: number }

/** What a clock in [timeZone] shows at [date] (UTC needs no conversion). */
export function wallTimeOf(date: Date, timeZone: string = "UTC"): WallTime {
    if (timeZone === "UTC") {
        return { year: date.getUTCFullYear(), month: date.getUTCMonth(), day: date.getUTCDate(), hour: date.getUTCHours(),
                 minute: date.getUTCMinutes(), second: date.getUTCSeconds(), ms: date.getUTCMilliseconds() };
    }
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
        timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(date).map(part => [part.type, part.value]));
    return { year: Number(parts.year), month: Number(parts.month) - 1, day: Number(parts.day), hour: Number(parts.hour) % 24,
             minute: Number(parts.minute), second: Number(parts.second), ms: date.getUTCMilliseconds() };
}

/** The moment a clock in [timeZone] shows [wall] (the offset is found and checked again, for the changes of hour). */
export function dateFromWallTime(wall: WallTime, timeZone: string = "UTC"): Date {
    const asUtc = Date.UTC(wall.year, wall.month, wall.day, wall.hour, wall.minute, wall.second, wall.ms);
    if (timeZone === "UTC") return new Date(asUtc);
    const offsetAt = (instant: number) => {
        const seen = wallTimeOf(new Date(instant), timeZone);
        return Date.UTC(seen.year, seen.month, seen.day, seen.hour, seen.minute, seen.second, seen.ms) - instant;
    };
    const first = asUtc - offsetAt(asUtc);
    return new Date(asUtc - offsetAt(first));
}

/**
 * [date] plus [count] x [interval] on the calendar of [timeZone] (PLANS.TIMEZONE; UTC by default):
 *   day / week   the same time of day, [count] days (or weeks) later;
 *   month / year the same day of the month; when the target month is shorter, its last day
 *                (31 January + 1 month = 28 or 29 February; 29 February + 1 year = 28 February).
 * The day is always counted from [date] (the anchor), so a monthly period that starts on the 31st
 * ends on the last day of each shorter month.
 */
export function addInterval(date: Date, interval: BillingInterval, count: number = 1, timeZone: string = "UTC"): Date {
    const wall = wallTimeOf(date, timeZone);
    if (interval === "day" || interval === "week") {
        const days = (interval === "week" ? 7 : 1) * count;
        const moved = new Date(Date.UTC(wall.year, wall.month, wall.day + days));
        return dateFromWallTime({ ...wall, year: moved.getUTCFullYear(), month: moved.getUTCMonth(), day: moved.getUTCDate() }, timeZone);
    }
    const months = interval === "year" ? 12 * count : count;
    const first = new Date(Date.UTC(wall.year, wall.month + months, 1));
    const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    return dateFromWallTime({ ...wall, year: first.getUTCFullYear(), month: first.getUTCMonth(), day: Math.min(wall.day, lastDay) }, timeZone);
}

/** [date] plus [days] days. */
export function addDays(date: Date, days: number): Date {
    return new Date(date.getTime() + days * 86_400_000);
}
