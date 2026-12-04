/*
    A cron expression from "every N minutes", for the jobs whose pace is a setting (PLANS.MAINTENANCE_INTERVAL_MINUTES).
    Only the paces that split an hour or a day evenly are used, so the run times do not drift at midnight or at the end
    of the hour: 1, 2, 3, 5, 10, 15, 20, 30 minutes, then 1, 2, 3, 4, 6, 8, 12 hours and 24 hours (once a day, at 00:00).
    Any other number is rounded DOWN to the nearest of these (never to a slower pace than asked for).
*/

export const ALLOWED_INTERVAL_MINUTES: ReadonlyArray<number> = Object.freeze([1, 2, 3, 5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 480, 720, 1440]);

/** The pace in use for [minutes] (the nearest allowed value that is not above it; [fallback] when it is not a positive number). */
export function allowedIntervalMinutes(minutes: unknown, fallback: number = 60): number {
    const value = typeof minutes === "number" ? minutes : Number(minutes);
    if (!Number.isFinite(value) || value < 1) return fallback;
    let chosen = ALLOWED_INTERVAL_MINUTES[0];
    for (const allowed of ALLOWED_INTERVAL_MINUTES) {
        if (allowed <= value) chosen = allowed;
    }
    return chosen;
}

/** The node-cron expression that runs every [minutes] (see allowedIntervalMinutes). */
export function cronEveryMinutes(minutes: unknown, fallback: number = 60): string {
    const every = allowedIntervalMinutes(minutes, fallback);
    if (every < 60) return `*/${every} * * * *`;
    if (every === 60) return "0 * * * *";
    if (every === 1440) return "0 0 * * *";
    return `0 */${every / 60} * * *`;
}
