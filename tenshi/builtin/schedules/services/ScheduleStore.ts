import { EntityManager } from "typeorm";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { quoteIdentifier } from "@TenshiJS/persistance/MigrationHelpers";
import { SchedulePerson, ScheduleReason } from "@TenshiJS/schedules/ScheduleKinds";
import { ScheduleFrequency, ScheduleWhen } from "@TenshiJS/schedules/ScheduleClock";

/* 3.1.26: the SQL of the schedules (tables schedules and schedule_runs). Every read of a person carries their space and their id. */

export type ScheduleRunStatus = "queued" | "running" | "done" | "waiting" | "failed" | "skipped";

export interface ScheduleRow {
    id: number;
    space: string;
    user_id: string;
    kind: string;
    target_id: string;
    title: string;
    options: string;
    frequency: ScheduleFrequency;
    days: string;
    time: string;
    time_zone: string;
    max_credits: number | null;
    email: number | boolean;
    active: number | boolean;
    off_reason: string | null;
    failures: number;
    next_run_at: Date;
}

export interface ScheduleRunRow {
    id: string;
    schedule_id: number;
    status: ScheduleRunStatus;
    reason: ScheduleReason | null;
    link: string | null;
    ref: string | null;
    credits: number;
    by_hand: number | boolean;
    created_date: Date;
    finished_date: Date | null;
}

/** The values of a schedule a person writes. */
export interface ScheduleValues {
    kind: string;
    target_id: string;
    title: string;
    options: string;
    frequency: ScheduleFrequency;
    days: string;
    time: string;
    time_zone: string;
    max_credits: number | null;
    email: number;
    next_run_at: Date;
}

const COLUMNS = "id, space, user_id, kind, target_id, title, options, frequency, days, `time`, time_zone, max_credits, email, active, off_reason, failures, next_run_at";
/** What a person writes, in this order: the names of the SQL come from here, never from the keys of an object. */
const WRITTEN = ["kind", "target_id", "title", "options", "frequency", "days", "time", "time_zone", "max_credits", "email", "next_run_at"] as const satisfies ReadonlyArray<keyof ScheduleValues>;
const WRITTEN_COLUMNS = WRITTEN.map(quoteIdentifier).join(", ");
const WRITTEN_MARKS = WRITTEN.map(() => "?").join(", ");
const WRITTEN_SETS = WRITTEN.map(name => `${quoteIdentifier(name)} = ?`).join(", ");
const RUN_COLUMNS = "id, schedule_id, status, reason, link, ref, credits, by_hand, created_date, finished_date";
const LAST_COLUMNS = RUN_COLUMNS.split(", ").map(name => `r.${name}`).join(", ");
/** A time that did not end yet. */
export const OPEN_STATUSES: ScheduleRunStatus[] = ["queued", "running", "waiting"];

export function whenOf(row: Pick<ScheduleRow, "frequency" | "days" | "time" | "time_zone">): ScheduleWhen {
    return { frequency: row.frequency, days: JSON.parse(row.days) as number[], time: row.time, timeZone: row.time_zone };
}

async function manager(): Promise<EntityManager> {
    return (await Database.getInstance()).manager;
}

type Whose = Pick<SchedulePerson, "userId"> & { space: string };

export class ScheduleStore {
    async ofPerson(whose: Whose): Promise<ScheduleRow[]> {
        return (await manager()).query(`SELECT ${COLUMNS} FROM schedules WHERE space = ? AND user_id = ? ORDER BY active DESC, next_run_at, id`, [whose.space, whose.userId]);
    }

    async one(whose: Whose, id: string): Promise<ScheduleRow | null> {
        const rows: ScheduleRow[] = await (await manager()).query(`SELECT ${COLUMNS} FROM schedules WHERE id = ? AND space = ? AND user_id = ?`, [id, whose.space, whose.userId]);
        return rows[0] ?? null;
    }

    async insert(whose: Whose, values: ScheduleValues): Promise<number> {
        const result = await (await manager()).query(
            `INSERT INTO schedules (space, user_id, ${WRITTEN_COLUMNS}) VALUES (?, ?, ${WRITTEN_MARKS})`,
            [whose.space, whose.userId, ...WRITTEN.map(name => values[name])]);
        return Number(result.insertId);
    }

    /** The whole schedule again: on, and with its count of failures at 0. */
    async update(id: number, values: ScheduleValues): Promise<void> {
        await (await manager()).query(
            `UPDATE schedules SET ${WRITTEN_SETS}, active = 1, off_reason = NULL, failures = 0, updated_date = CURRENT_TIMESTAMP WHERE id = ?`,
            [...WRITTEN.map(name => values[name]), id]);
    }

    /** On (from [next]) or off, by the person. */
    async turn(id: number, active: boolean, next: Date): Promise<void> {
        await (await manager()).query("UPDATE schedules SET active = ?, off_reason = NULL, failures = 0, next_run_at = ?, updated_date = CURRENT_TIMESTAMP WHERE id = ?", [active ? 1 : 0, next, id]);
    }

    async remove(id: number): Promise<void> {
        const db = await manager();
        await db.query("DELETE FROM schedule_runs WHERE schedule_id = ?", [id]);
        await db.query("DELETE FROM schedules WHERE id = ?", [id]);
    }

    /** The ones whose hour came, the oldest first. */
    async due(now: Date, limit: number): Promise<ScheduleRow[]> {
        return (await manager()).query(`SELECT ${COLUMNS} FROM schedules WHERE active = 1 AND next_run_at <= ? ORDER BY next_run_at, id LIMIT ?`, [now, Math.floor(limit)]);
    }

    /** Takes this time of [row]: false when another machine did. */
    async claim(row: ScheduleRow, next: Date, db: EntityManager): Promise<boolean> {
        const result = await db.query("UPDATE schedules SET next_run_at = ? WHERE id = ? AND active = 1 AND next_run_at = ?", [next, row.id, row.next_run_at]);
        return Number(result.affectedRows) === 1;
    }

    /** The schedule of the time [runId], for the worker. */
    async ofRun(runId: string): Promise<{ schedule: ScheduleRow; run: ScheduleRunRow } | null> {
        const db = await manager();
        const runs: ScheduleRunRow[] = await db.query(`SELECT ${RUN_COLUMNS} FROM schedule_runs WHERE id = ?`, [runId]);
        if (runs[0] === undefined) return null;
        const rows: ScheduleRow[] = await db.query(`SELECT ${COLUMNS} FROM schedules WHERE id = ?`, [runs[0].schedule_id]);
        return rows[0] === undefined ? null : { schedule: rows[0], run: runs[0] };
    }

    /** How one time of [id] left it: its failures in a row, its title now, and off when there is an [offReason]. */
    async ended(id: number, how: { failures: number; title: string; offReason: string | null }): Promise<void> {
        await (await manager()).query("UPDATE schedules SET failures = ?, title = ?, active = IF(? IS NULL, active, 0), off_reason = COALESCE(?, off_reason) WHERE id = ?",
            [how.failures, how.title, how.offReason, how.offReason, id]);
    }

    //*************************************** */
    //   Each time
    //*************************************** */

    async insertRun(run: { id: string; scheduleId: number; status: ScheduleRunStatus; reason: ScheduleReason | null; byHand: boolean }, db: EntityManager): Promise<void> {
        const ended = run.status === "skipped";
        await db.query(
            "INSERT INTO schedule_runs (id, schedule_id, status, reason, by_hand, created_date, finished_date) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [run.id, run.scheduleId, run.status, run.reason, run.byHand ? 1 : 0, new Date(), ended ? new Date() : null]);
    }

    /** Moves the time [id] only from one of [from]: two workers never both end it. */
    async moveRun(id: string, from: ScheduleRunStatus[], change: { status: ScheduleRunStatus; reason?: ScheduleReason | null; link?: string | null; ref?: string | null; credits?: number }): Promise<boolean> {
        const ended = change.status !== "running";
        const result = await (await manager()).query(
            "UPDATE schedule_runs SET status = ?, reason = ?, link = COALESCE(?, link), ref = COALESCE(?, ref), credits = COALESCE(?, credits), finished_date = ? WHERE id = ? AND status IN (?)",
            [change.status, change.reason ?? null, change.link ?? null, change.ref ?? null, change.credits ?? null, ended ? new Date() : null, id, from]);
        return Number(result.affectedRows) === 1;
    }

    /** The last time of each schedule of [ids]. */
    async lastRuns(ids: number[]): Promise<Map<number, ScheduleRunRow>> {
        if (ids.length === 0) return new Map();
        const rows: ScheduleRunRow[] = await (await manager()).query(
            `SELECT ${LAST_COLUMNS} FROM schedules s JOIN schedule_runs r
                ON r.id = (SELECT x.id FROM schedule_runs x WHERE x.schedule_id = s.id ORDER BY x.created_date DESC, x.id DESC LIMIT 1)
              WHERE s.id IN (?)`, [ids]);
        return new Map(rows.map(row => [Number(row.schedule_id), row]));
    }

    /** The last [limit] times of [scheduleId], the newest first (without [except]). */
    async runsOf(scheduleId: number, limit: number, except: string | null = null): Promise<ScheduleRunRow[]> {
        return (await manager()).query(
            `SELECT ${RUN_COLUMNS} FROM schedule_runs WHERE schedule_id = ? AND id <> ? ORDER BY created_date DESC, id DESC LIMIT ?`,
            [scheduleId, except ?? "", Math.floor(limit)]);
    }

    async purgeRuns(before: Date): Promise<number> {
        const result = await (await manager()).query("DELETE FROM schedule_runs WHERE created_date < ? AND status NOT IN (?)", [before, OPEN_STATUSES]);
        return Number(result.affectedRows ?? 0);
    }
}

let instance: ScheduleStore | null = null;

export function scheduleStore(): ScheduleStore {
    instance ??= new ScheduleStore();
    return instance;
}
