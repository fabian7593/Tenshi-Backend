import { randomUUID } from "crypto";
import { EntityManager } from "typeorm";
import { config } from "@TenshiJS/index";
import { RequestViewer } from "@TenshiJS/generics/Controller/ActionController";
import { languageOfUser } from "@TenshiJS/i18n/PersonLanguage";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { jobQueue } from "@TenshiJS/queue/JobQueue";
import { nextRun } from "@TenshiJS/schedules/ScheduleClock";
import { ScheduleKind, SchedulePerson, ScheduleReason, scheduleKind, scheduleKindsOn } from "@TenshiJS/schedules/ScheduleKinds";
import { companyOfRequest, spaceOfRequest } from "@TenshiJS/builtin/organization/utils/CompanyItems";
import { ScheduleInput } from "@TenshiJS/builtin/schedules/dtos/ScheduleDTO";
import { OPEN_STATUSES, ScheduleRow, ScheduleRunRow, ScheduleValues, scheduleStore, whenOf } from "@TenshiJS/builtin/schedules/services/ScheduleStore";
import { ScheduleError } from "@TenshiJS/builtin/schedules/utils/ScheduleErrors";

/*
    3.1.26: what each person scheduled: a task of the AI or a dashboard, every day, some days of the week or a day of the month. It
    is only theirs and runs as them. The worker is ScheduleWorker.
*/

export const SCHEDULE_RUN_JOB = "schedule.run";
/** The times GET /schedules/:id/runs answers. */
const HISTORY = 30;

export interface ScheduleRunPayload {
    runId: string;
}

/** A time as the API answers it. */
export function runToResponse(run: ScheduleRunRow) {
    return {
        id: run.id, status: run.status, reason: run.reason, link: run.link, credits: Number(run.credits), by_hand: Boolean(Number(run.by_hand)),
        created_date: run.created_date, finished_date: run.finished_date,
    };
}

/** A time that is still open after this long lost its worker. */
const LOST_MS = 2 * 60 * 60_000;

/** [run] as it is now: one that waited for an approval may have ended since (its kind says it), and one nobody works on failed. */
export async function settleRun(run: ScheduleRunRow, kind: ScheduleKind | null): Promise<ScheduleRunRow> {
    let status: "done" | "failed" | null = null;
    if (run.status === "waiting") status = run.ref === null || kind?.settled === undefined ? null : await kind.settled(run.ref);
    else if (OPEN_STATUSES.includes(run.status) && Date.now() - new Date(run.created_date).getTime() > LOST_MS) status = "failed";
    if (status === null) return run;
    const reason = status === "done" ? null : "failed";
    await scheduleStore().moveRun(run.id, [run.status], { status, reason });
    return { ...run, status, reason };
}

/** Whether a kind uses credits in this SaaS. */
const spends = (kind: ScheduleKind): boolean => kind.spends && isModuleActive("credits");

export class ScheduleService {
    private async personOf(viewer: RequestViewer): Promise<SchedulePerson> {
        return { userId: viewer.userId, role: viewer.role, isAdmin: viewer.isAdmin, organizationId: companyOfRequest(), language: await languageOfUser(viewer.userId) };
    }

    private whoseOf(viewer: RequestViewer) {
        return { userId: viewer.userId, space: spaceOfRequest() };
    }

    private toResponse(row: ScheduleRow, last: ScheduleRunRow | null) {
        return {
            id: String(row.id), kind: row.kind, target_id: row.target_id, title: row.title, options: JSON.parse(row.options) as Record<string, unknown>,
            frequency: row.frequency, days: JSON.parse(row.days) as number[], time: row.time, time_zone: row.time_zone,
            max_credits: row.max_credits === null ? null : Number(row.max_credits), email: Boolean(Number(row.email)),
            active: Boolean(Number(row.active)), off_reason: row.off_reason,
            next_run_at: Number(row.active) ? row.next_run_at : null,
            last: last === null ? null : runToResponse(last),
        };
    }

    /** GET /schedules: mine here, the next ones first; what can be scheduled now and the limits. */
    async view(viewer: RequestViewer) {
        const rows = await scheduleStore().ofPerson(this.whoseOf(viewer));
        const [last, kinds] = await Promise.all([scheduleStore().lastRuns(rows.map(row => row.id)), scheduleKindsOn()]);
        const schedules = [];
        for (const row of rows) {
            const run = last.get(Number(row.id)) ?? null;
            schedules.push(this.toResponse(row, run === null ? null : await settleRun(run, scheduleKind(row.kind))));
        }
        const settings = config.SCHEDULES;
        return {
            schedules,
            kinds: kinds.map(kind => ({ kind: kind.kind, spends: spends(kind), files: settings.EMAIL_FILES ? [...kind.files] : [] })),
            limits: { mine: settings.MAX_PERSON, default_credits: config.AI.AGENTS.DEFAULT_MAX_CREDITS, max_credits: config.AI.AGENTS.MAX_CREDITS },
        };
    }

    /** GET /schedules/:id */
    async one(viewer: RequestViewer, id: string) {
        const row = await this.mine(viewer, id);
        return this.toResponse(row, (await scheduleStore().lastRuns([row.id])).get(Number(row.id)) ?? null);
    }

    private async mine(viewer: RequestViewer, id: string): Promise<ScheduleRow> {
        const row = /^\d{1,10}$/.test(id) ? await scheduleStore().one(this.whoseOf(viewer), id) : null;
        if (row === null) throw ScheduleError.notFound("Schedule");
        return row;
    }

    /** [input] checked by its kind, with its next time. */
    private async valuesOf(viewer: RequestViewer, input: ScheduleInput): Promise<ScheduleValues> {
        const kind = scheduleKind(input.kind);
        if (kind === null || !(await kind.isOn())) {
            throw ScheduleError.invalid(`"kind" must be one of: ${(await scheduleKindsOn()).map(item => item.kind).join(", ")}`, "kind", "invalid");
        }
        const target = await kind.check(await this.personOf(viewer), input.targetId, input.options);
        return {
            kind: kind.kind, target_id: target.targetId, title: target.title.slice(0, 160), options: JSON.stringify(target.options),
            frequency: input.when.frequency, days: JSON.stringify(input.when.days), time: input.when.time, time_zone: input.when.timeZone,
            // 0 in the configuration: a time has no cap unless the person gives one
            max_credits: spends(kind) ? input.maxCredits ?? (config.AI.AGENTS.DEFAULT_MAX_CREDITS || null) : null,
            email: input.email ? 1 : 0, next_run_at: nextRun(input.when, new Date()),
        };
    }

    /** POST /schedules */
    async create(viewer: RequestViewer, input: ScheduleInput) {
        const values = await this.valuesOf(viewer, input);
        const max = config.SCHEDULES.MAX_PERSON;
        if ((await scheduleStore().ofPerson(this.whoseOf(viewer))).length >= max) {
            throw ScheduleError.conflict(`There are already ${max} schedules: delete one to add another`).with({ reason: "too_many_schedules", max });
        }
        return this.one(viewer, String(await scheduleStore().insert(this.whoseOf(viewer), values)));
    }

    /** PUT /schedules/:id: the whole schedule again; it is on from then. */
    async update(viewer: RequestViewer, id: string, input: ScheduleInput) {
        const row = await this.mine(viewer, id);
        await scheduleStore().update(row.id, await this.valuesOf(viewer, input));
        return this.one(viewer, id);
    }

    /** PUT /schedules/:id/active { active } */
    async turn(viewer: RequestViewer, id: string, active: boolean) {
        const row = await this.mine(viewer, id);
        await scheduleStore().turn(row.id, active, nextRun(whenOf(row), new Date()));
        return this.one(viewer, id);
    }

    /** DELETE /schedules/:id, with its history. What it made (a conversation) stays. */
    async remove(viewer: RequestViewer, id: string): Promise<{ id: string; kind: string; title: string }> {
        const row = await this.mine(viewer, id);
        await scheduleStore().remove(row.id);
        return { id, kind: row.kind, title: row.title };
    }

    /** POST /schedules/:id/run: one time now, also when it is off; its hours do not change. */
    async runNow(viewer: RequestViewer, id: string) {
        const row = await this.mine(viewer, id);
        const last = (await scheduleStore().lastRuns([row.id])).get(Number(row.id));
        if (last !== undefined && OPEN_STATUSES.includes((await settleRun(last, scheduleKind(row.kind))).status)) {
            throw ScheduleError.conflict("The time before did not end yet").with({ reason: "schedule_open", link: last.link });
        }
        await enqueueRun(row.id, { byHand: true });
        return this.one(viewer, id);
    }

    /** GET /schedules/:id/runs: its last times, the newest first. */
    async history(viewer: RequestViewer, id: string) {
        const row = await this.mine(viewer, id);
        const runs = [];
        for (const run of await scheduleStore().runsOf(row.id, HISTORY)) runs.push(runToResponse(await settleRun(run, scheduleKind(row.kind))));
        return { runs };
    }
}

/**
 * One time of [scheduleId] in the queue, or only in its history when it is [skipped]. [claim] goes in the same transaction: when
 * it answers false another machine took this time, and nothing is written (null).
 */
export async function enqueueRun(scheduleId: number, how: { byHand: boolean; skipped?: ScheduleReason | null; claim?: (db: EntityManager) => Promise<boolean> }): Promise<string | null> {
    const id = randomUUID();
    const skipped = how.skipped ?? null;
    return withTransaction(async (db) => {
        if (how.claim !== undefined && !(await how.claim(db))) return null;
        await scheduleStore().insertRun({ id, scheduleId, status: skipped === null ? "queued" : "skipped", reason: skipped, byHand: how.byHand }, db);
        if (skipped !== null) return id;
        await jobQueue.enqueue(SCHEDULE_RUN_JOB, { runId: id } satisfies ScheduleRunPayload, { manager: db, idempotencyKey: `${SCHEDULE_RUN_JOB}:${id}` });
        return id;
    });
}

let instance: ScheduleService | null = null;

export function scheduleService(): ScheduleService {
    instance ??= new ScheduleService();
    return instance;
}
