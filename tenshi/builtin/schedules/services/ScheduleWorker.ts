import { config } from "@TenshiJS/index";
import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { isAIError } from "@TenshiJS/ai/AIErrors";
import { identityCan, identityOfUser } from "@TenshiJS/rbac/UserIdentity";
import { isSuperAdminRole } from "@TenshiJS/rbac/SuperAdmin";
import { CreditScope, withCreditScope } from "@TenshiJS/credits/CreditScope";
import { isCreditRefusal } from "@TenshiJS/credits/SpendCredits";
import { RequestError } from "@TenshiJS/errors/RequestError";
import { systemContext } from "@TenshiJS/events/EventContext";
import { eventBus } from "@TenshiJS/events/EventBus";
import { languageOfUser } from "@TenshiJS/i18n/PersonLanguage";
import { JobContext } from "@TenshiJS/queue/JobQueue";
import { ORGANIZATION_SPACE_PREFIX } from "@TenshiJS/ai/rag/RagSpace";
import { nextRun } from "@TenshiJS/schedules/ScheduleClock";
import { SchedulePerson, ScheduleOutcome, ScheduleReason, ScheduleStop, scheduleKind } from "@TenshiJS/schedules/ScheduleKinds";
import { runWithTenant } from "@TenshiJS/tenancy/TenantContext";
import { insertLogBackend } from "@TenshiJS/utils/logsUtils";
import { tellDone, tellStopped } from "@TenshiJS/builtin/schedules/services/ScheduleNotices";
import { ScheduleRunPayload, enqueueRun, settleRun } from "@TenshiJS/builtin/schedules/services/ScheduleService";
import { OPEN_STATUSES, ScheduleRow, ScheduleRunRow, scheduleStore, whenOf } from "@TenshiJS/builtin/schedules/services/ScheduleStore";
import { SCHEDULE_USE_PERMISSION } from "@TenshiJS/builtin/schedules/utils/SchedulePermissions";

/*
    3.1.26: what runs the schedules.

        every minute   runDueSchedules: each schedule whose hour came is moved to its next one and its time goes to the queue, both
                       in one transaction, so two machines never run the same time
        the queue      handleScheduleRun: the time itself, as the person (their role is read again now), inside their company and
                       with the cap of credits they gave it

    An hour that passed while the server was stopped runs once when it comes back; after SCHEDULES.LATE_HOURS it is skipped.
*/

const HOUR_MS = 60 * 60_000;
/** How many are read at once. */
const BATCH = 100;

function organizationOf(space: string): string | null {
    return space.startsWith(ORGANIZATION_SPACE_PREFIX) ? space.slice(ORGANIZATION_SPACE_PREFIX.length) : null;
}

/** Why the time of [row] is not run now, or null: it is too late, or the one before still waits for the person. */
async function skipReason(row: ScheduleRow, now: Date): Promise<ScheduleReason | null> {
    if (now.getTime() - new Date(row.next_run_at).getTime() > config.SCHEDULES.LATE_HOURS * HOUR_MS) return "late";
    const last = (await scheduleStore().lastRuns([row.id])).get(Number(row.id));
    return last !== undefined && OPEN_STATUSES.includes((await settleRun(last, scheduleKind(row.kind))).status) ? "open" : null;
}

async function logFailure(schedule: ScheduleRow, error: unknown): Promise<void> {
    await insertLogBackend("schedules", "ScheduleWorker", `The schedule ${schedule.id} (${schedule.kind}) failed: ${error instanceof Error ? error.message : String(error)}`,
        null, "ERROR", null, null).catch(() => undefined);
}

/** The job of every minute. Answers how many times went to the queue. */
export async function runDueSchedules(now: Date = new Date()): Promise<number> {
    let queued = 0;
    for (;;) {
        const rows = await scheduleStore().due(now, BATCH);
        let taken = 0;
        for (const row of rows) {
            try {
                const next = nextRun(whenOf(row), now);
                const skipped = await skipReason(row, now);
                if (await enqueueRun(row.id, { byHand: false, skipped, claim: db => scheduleStore().claim(row, next, db) }) === null) continue;
                taken++;
                if (skipped === null) queued++;
            } catch (error) {
                // One that cannot be read never stops the others
                await logFailure(row, error);
            }
        }
        if (rows.length < BATCH || taken === 0) return queued;
    }
}

/** Who the schedule runs for, as a request of theirs would be now. */
async function personOf(schedule: ScheduleRow): Promise<SchedulePerson> {
    const organizationId = organizationOf(schedule.space);
    const identity = await identityOfUser(schedule.user_id, organizationId);
    if (identity === null || !(await identityCan(identity, SCHEDULE_USE_PERMISSION))) throw new ScheduleStop("no_access");
    const role = identity.role ?? null;
    return { userId: schedule.user_id, role, isAdmin: isSuperAdminRole(role), organizationId, language: await languageOfUser(schedule.user_id) };
}

async function runOnce(schedule: ScheduleRow, run: ScheduleRunRow, scope: CreditScope): Promise<ScheduleOutcome> {
    const person = await personOf(schedule);
    const kind = scheduleKind(schedule.kind);
    const context = { ...systemContext(), actorId: person.userId, actorRole: person.role, ...(person.organizationId === null ? {} : { organizationId: person.organizationId }) };
    return runWithTenant(person.organizationId, async () => {
        if (kind === null || !(await kind.isOn())) throw new ScheduleStop("not_available");
        return withCreditScope(scope, () => kind.run(person, {
            runId: run.id, targetId: schedule.target_id, options: JSON.parse(schedule.options) as Record<string, unknown>,
            maxCredits: scope.cap, email: Boolean(Number(schedule.email)),
        }));
    }, context);
}

/** Why [error] ended the time, or null: trying it again may work. */
function reasonOf(error: unknown, scope: CreditScope): ScheduleReason | null {
    if (error instanceof ScheduleStop) return error.reason;
    if (scope.refused) return "cap";
    if (isCreditRefusal(error) || (isAIError(error) && error.code === "insufficient_credits")) return "no_credits";
    if (error instanceof RequestError && error.status === ConstStatusJson.PAYMENT_REQUIRED) return "no_credits";
    // What it runs changed, is not there or is not for this person now; a 503 is tried again
    if (error instanceof RequestError && error.status !== ConstStatusJson.SERVICE_UNAVAILABLE) return (error.fieldErrors ?? []).length > 0 ? "values" : "not_available";
    return null;
}

/** The time ended badly: its row, the failures in a row of its schedule (off after SCHEDULES.MAX_FAILURES) and the person is told. */
async function stop(schedule: ScheduleRow, run: ScheduleRunRow, reason: ScheduleReason, credits: number): Promise<void> {
    if (!(await scheduleStore().moveRun(run.id, ["running"], { status: "failed", reason, credits }))) return;
    const byHand = Boolean(Number(run.by_hand));
    const failures = byHand ? Number(schedule.failures) : Number(schedule.failures) + 1;
    const offReason = reason === "no_access" ? "no_access" : !byHand && failures >= config.SCHEDULES.MAX_FAILURES ? "failures" : null;
    await scheduleStore().ended(schedule.id, { failures, title: schedule.title, offReason });
    // Who is not here any more is not written to
    if (reason !== "no_access") await tellStopped(schedule, reason, offReason !== null);
    await eventBus.publish("schedule.failed", { ...scheduleFacts(schedule, run), reason, turnedOff: offReason !== null });
}

/** Phase 4: what the events of a time of a schedule carry (the outgoing webhooks offer them): ids and small facts, never what it made. */
function scheduleFacts(schedule: ScheduleRow, run: ScheduleRunRow) {
    const organizationId = organizationOf(schedule.space);
    return {
        scheduleId: Number(schedule.id), runId: String(run.id), kind: schedule.kind, userId: schedule.user_id, organizationId,
        context: { ...systemContext(), actorId: schedule.user_id },
    };
}

/** The job "schedule.run". Safe to run again: only an open time works, and it ends once. */
export async function handleScheduleRun(payload: ScheduleRunPayload, job: Pick<JobContext, "isLastAttempt">): Promise<void> {
    const found = await scheduleStore().ofRun(payload.runId);
    if (found === null || !(await scheduleStore().moveRun(payload.runId, ["queued", "running"], { status: "running" }))) return;
    const { schedule, run } = found;
    // What an attempt before this one used counts
    const scope: CreditScope = { cap: schedule.max_credits === null ? null : Number(schedule.max_credits), used: Number(run.credits), refused: false };
    let outcome: ScheduleOutcome;
    try {
        outcome = await runOnce(schedule, run, scope);
    } catch (error) {
        const reason = reasonOf(error, scope);
        if (reason === null && !job.isLastAttempt) {
            await scheduleStore().moveRun(run.id, ["running"], { status: "running", credits: scope.used });
            throw error;
        }
        if (reason === null) await logFailure(schedule, error);
        return stop(schedule, run, reason ?? "failed", scope.used);
    }
    const title = outcome.title?.slice(0, 160) ?? schedule.title;
    if (!(await scheduleStore().moveRun(run.id, ["running"], { status: outcome.status, link: outcome.link, ref: outcome.ref ?? null, credits: scope.used }))) return;
    await scheduleStore().ended(schedule.id, { failures: 0, title, offReason: null });
    await tellDone({ ...schedule, title }, outcome);
    await eventBus.publish("schedule.finished", { ...scheduleFacts(schedule, run), status: outcome.status });
}

/** The history older than SCHEDULES.HISTORY_DAYS goes (0: never); one that waits for an approval stays. */
export async function purgeScheduleRuns(now: Date = new Date()): Promise<number> {
    const days = config.SCHEDULES.HISTORY_DAYS;
    return days > 0 ? scheduleStore().purgeRuns(new Date(now.getTime() - days * 24 * HOUR_MS)) : 0;
}
