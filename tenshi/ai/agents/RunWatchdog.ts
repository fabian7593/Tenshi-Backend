import ConfigManager from "tenshi/config/ConfigManager";
import { withoutTenant } from "tenshi/tenancy/TenantContext";
import { JobRepository } from "tenshi/queue/JobRepository";
import { partialOf, RunLifecycle } from "tenshi/ai/agents/RunLifecycle";
import { OPEN_RUN_STATES, RunRepository } from "tenshi/ai/agents/RunRepository";

/*
    The job of the stuck runs (tenshi:ai-runs, every minute;): no run of agents stays open
    (queued or running) for ever.

      orphans   an open run whose job ended (succeeded, dead, canceled) or does not exist: nobody
                will take it again. It FAILS with the reason (the last error of its job, e.g. "the
                worker stopped answering during the last attempt"), and its held credits are released.
                One that was asked to cancel ends with its partial result instead.
      stalled   an open run that made no progress for AI.AGENTS.STUCK_MINUTES while nobody works on
                it (its job waits, or its worker stopped answering and no other one took it: the
                queue is off, every process is down...). It PAUSES with the reason "stalled": the user
                continues it (a new job) or closes it. Its waiting job is canceled.

    A run whose worker is alive (its job is running with a lease that did not end) is never touched,
    however long its step takes. A run moves within the last minute is left for the next round.
*/

/** The most runs one round handles (the rest waits for the next one). */
const BATCH = 500;

/** A run is left alone this long after its last move (its job may be about to start or to end). */
const GRACE_MS = 60_000;

export async function superviseAgentRuns(now: Date = new Date(), lifecycle: RunLifecycle = new RunLifecycle(),
                                         jobs: JobRepository = new JobRepository()): Promise<{ failed: number; closed: number; paused: number }> {
    return withoutTenant("the job of the stuck runs of agents", async () => {
        const runs: RunRepository = lifecycle.runs;
        const result = { failed: 0, closed: 0, paused: 0 };

        for (const orphan of await runs.orphanRuns(new Date(now.getTime() - GRACE_MS), BATCH)) {
            const run = await runs.findForWorker(orphan.id);
            if (run === null) continue;
            if (Number(orphan.cancel_requested) === 1) {
                if (await lifecycle.close(run, OPEN_RUN_STATES, null, "canceled", partialOf(run.name, await runs.stepsOf(run.id)))) result.closed++;
                continue;
            }
            const why = orphan.job_status === null
                ? "the job of the run does not exist"
                : `the job of the run ended (${orphan.job_status}) without ending the run${orphan.last_error ? `: ${orphan.last_error}` : ""}`;
            if (await lifecycle.fail(run, OPEN_RUN_STATES, null, why, "interrupted")) result.failed++;
        }

        const minutes = ConfigManager.getInstance().getConfig().AI.AGENTS.STUCK_MINUTES;
        for (const stalled of await runs.stalledRuns(new Date(now.getTime() - minutes * 60_000), now, BATCH)) {
            const run = await runs.findForWorker(stalled.id);
            if (run === null) continue;
            if (await lifecycle.pause(run, OPEN_RUN_STATES, null, "stalled", { minutes })) {
                result.paused++;
                if (stalled.job_id !== null && stalled.job_status !== "running") await jobs.cancel(stalled.job_id);
            }
        }
        return result;
    });
}
