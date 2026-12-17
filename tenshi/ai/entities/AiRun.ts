import { Entity, PrimaryColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * One run of an orchestration of agents (table ai_runs). Every run is a job of the durable
 * queue and its steps are checkpoints (ai_run_steps), so a run that stops in the middle (a pause, a
 * crash of its worker) goes on from its last step. A run is always in one of these states:
 *
 *   queued     waiting for a worker (a job of the queue)
 *   running    a worker runs it now (it holds lease_token)
 *   paused     it waits for a person: pause_reason says why (budget, approval, user, limit, stalled);
 *              POST /ai/runs/:id/continue goes on, POST /ai/runs/:id/close keeps the partial result
 *   completed  it ended: output is the answer (is_partial = 1 when it was closed or canceled first)
 *   failed     it could not end: error_message says why, and its reserved credits were released
 *
 * queued and running never stay open: the job tenshi:ai-runs pauses or fails the runs that nobody
 * works on (see tenshi/ai/agents/RunWatchdog.ts). Multi-tenant: a row of the organization (tenant_id).
 */
@Entity("ai_runs")
@Index("IDX_ai_runs_user", ["user_id", "created_date"])
@Index("IDX_ai_runs_status", ["status", "updated_date"])
@Index("IDX_ai_runs_tenant", ["tenant_id"])
export class AiRun {
  /** A random UUID made by the application */
  @PrimaryColumn({ type: "varchar", length: 36 })
  id: string;

  /** The user that started it (null for jobs) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  user_id: string | null;

  /** Multi-tenant: the organization of the run (null in single mode) */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  /** The registered agent run ("draft-verify-refine"...) */
  @Column({ type: "varchar", length: 100 })
  name: string;

  /** queued, running, paused, completed or failed (see the top) */
  @Column({ type: "varchar", length: 30 })
  status: string;

  /** The conversation the run belongs to (ai_conversations.id): its input, pauses, decisions and answer */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  conversation_id: string | null;

  /** The input of the run as JSON (what POST /ai/runs received, after its checks) */
  @Column({ type: "mediumtext", nullable: true })
  input: string | null;

  /** 3.1.27: what it may look in ("sources,general,web", the ones that are on); null: the agent has no choice (RunKnowledge) */
  @Column({ type: "varchar", length: 40, nullable: true, default: null })
  knowledge: string | null;

  /** The job of the queue that runs it now (jobs.id): a job of an older turn does nothing */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  job_id: number | null;

  /** How many times it went on after a pause (part of the idempotency key of its jobs) */
  @Column({ type: "int", unsigned: true, default: 0 })
  resumes: number;

  /** The worker that runs it now writes only while it holds this token (null when nobody runs it) */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  lease_token: string | null;

  /** budget, approval, user, limit or stalled (only while paused) */
  @Column({ type: "varchar", length: 30, nullable: true, default: null })
  pause_reason: string | null;

  /** What the pause needs (JSON): the step, the tool to approve, the question, the percent... */
  @Column({ type: "text", nullable: true })
  pause_detail: string | null;

  /** The decision of POST /continue that the next turn applies (JSON) */
  @Column({ type: "text", nullable: true })
  resume_decision: string | null;

  /** 1 = the owner chose to go on past the percent of the credits (only the 402 of no credits stops it then) */
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  budget_override: boolean;

  /** 3.1.22: the cap of credits of this run (null: none of its own); before the call that would pass it, it pauses */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  max_credits: number | null;

  /** 1 = POST /cancel asked a running run to stop at its next step */
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  cancel_requested: boolean;

  /**
   * closed (POST /close) or canceled (POST /cancel): the run ended before its last step. 3.1.25: out_of_bounds, what was asked broke the
   * rules. 3.1.27: unconfirmed, its answer may say that something was done and nothing was
   */
  @Column({ type: "varchar", length: 20, nullable: true, default: null })
  close_reason: string | null;

  /** 1 = output is the partial result of a run that was closed or canceled */
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_partial: boolean;

  @Column({ type: "int", unsigned: true, default: 0 })
  steps: number;

  @Column({ type: "int", unsigned: true, default: 0 })
  input_tokens: number;

  @Column({ type: "int", unsigned: true, default: 0 })
  output_tokens: number;

  /** AI credits charged to the calls of the run (module credits) */
  @Column({ type: "int", unsigned: true, default: 0 })
  credits: number;

  /** The time its steps took (the waits of the pauses are not counted) */
  @Column({ type: "int", unsigned: true, default: 0 })
  duration_ms: number;

  /** The final output (or the partial one) */
  @Column({ type: "mediumtext", nullable: true })
  output: string | null;

  /** The beginning of the final output (masked), to list runs without reading their steps */
  @Column({ type: "text", nullable: true })
  output_preview: string | null;

  /** 3.1.27: why it failed, for the person (RUN_ERROR_CODES): the screens write it in their words */
  @Column({ type: "varchar", length: 40, nullable: true, default: null })
  error_code: string | null;

  /** What the error said (never a stack trace), for who runs the application: the answers of the API do not carry it */
  @Column({ type: "varchar", length: 500, nullable: true, default: null })
  error_message: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  /** Moves with every checkpoint: the job of the stuck runs reads it */
  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  finished_date: Date | null;
}
