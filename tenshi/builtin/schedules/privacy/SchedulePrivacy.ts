import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";

/** 3.1.26: what a person scheduled is only theirs, with its history. */
export const schedulePrivacyHandler: PrivacyHandler = {
    name: "schedules",

    async export({ userId, manager }) {
        const schedules: Array<{ id: number; options: string; days: string }> = await manager.query(
            "SELECT id, kind, title, options, frequency, days, time, time_zone, max_credits, email, active, created_date FROM schedules WHERE user_id = ? ORDER BY id", [userId]);
        return { schedules: schedules.map(({ id: _id, ...schedule }) => ({ ...schedule, options: JSON.parse(schedule.options), days: JSON.parse(schedule.days) })) };
    },

    async erase({ userId, manager }) {
        await manager.query("DELETE FROM schedule_runs WHERE schedule_id IN (SELECT id FROM schedules WHERE user_id = ?)", [userId]);
        await manager.query("DELETE FROM schedules WHERE user_id = ?", [userId]);
    },
};
