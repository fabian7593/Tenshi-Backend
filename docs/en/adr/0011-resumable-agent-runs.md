# 0011. Agent runs that resume by re-execution with checkpoints

**Status:** accepted

## Context

An agent run can last minutes or hours: several model calls, tools, a person approving a step, a pause when credits run low. The process may restart or the worker may die. The run must continue, not start again, and it must not charge twice for steps already done.

## Decision

- A run is a **job of the queue** (`ai_runs` plus `ai_run_steps`). Each finished step is a **checkpoint** (its output and its credits).
- Resuming **re-executes the orchestration code**, and each step that already has a checkpoint returns its saved result instead of running again ("durable execution"). The orchestration stays ordinary, readable TypeScript. The price: it must be **deterministic** given the outputs of its steps (no `Date.now()` or `Math.random()` that changes the path); otherwise the run fails with `RunReplayError`.
- **Fencing:** each run has a `lease_token` besides the job lease. The job lease says who works; the token stops a slow worker that lost the job from writing a checkpoint or an end. A unique index on (run, step) is the second barrier.
- A run **pauses** (not fails) when an approval is needed, when the tool-loop limit is reached, a review does not approve, or credits reach the plan's pause percentage (`ai_credits_pause_at_percent`) or run out. The user can buy credits and continue, or close the run (it ends `completed` with `is_partial` and a `close_reason`).
- The pause percentage counts plan credits **and packs** in its base, because a pack is bought precisely to keep working.
- Only retryable AI errors are retried by the queue; any other error fails the run at once.
- The run duration is the sum of its steps, so hours waiting for approval do not count.

## Alternatives considered

- **Persist the call stack or use a workflow engine (Temporal and similar).** Powerful, but a large external dependency.
- **A state machine encoded by hand for each agent.** Verbose; every new agent repeats the plumbing.
- **Restart from the beginning.** Charges twice and repeats side effects.

## Consequences

- Authors of agents must keep orchestrations deterministic.
- If a worker dies *during* a model call, that call repeats on resume (charged again for that step); tools with a saved result do not repeat, and a tool that ran but was not saved repeats with the same idempotency key.
- Cancelling a running run waits for its next checkpoint.

## Related guides and tests

- [AI and agents](../modules/ai-and-agents.md), [AI credits](../modules/credits.md), [Queue and jobs](../modules/queue-and-jobs.md), [ADR 0007](0007-402-insufficient-credits.md)
- `test/integration/AgentRuns.test.ts`, `test/e2e/AgentRuns.e2e.test.ts`, `test/e2e/AgentRunsMulti.e2e.test.ts`
