import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * One step of a run (table ai_run_steps): an agent call, a verifier check, a routing decision, a
 * question to the user or a limit. The row is the CHECKPOINT of the step (its input, its
 * output, the tools it called, its tokens and credits), so a run that goes on after a pause or a
 * crash returns the saved output instead of doing the step again. One row per (run, step): unique.
 */
@Entity("ai_run_steps")
@Index("IDX_ai_run_steps_run_step", ["run_id", "step_index"], { unique: true })
export class AiRunStep {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** ai_runs.id */
  @Column({ type: "varchar", length: 36 })
  run_id: string;

  /** Order of the step in the run (0, 1, 2...) */
  @Column({ type: "int", unsigned: true })
  step_index: number;

  /** The agent or verifier name */
  @Column({ type: "varchar", length: 100 })
  agent: string;

  /** "agent", "verifier", "critic", "router", "user" (a question) or "limit" */
  @Column({ type: "varchar", length: 30 })
  kind: string;

  /** Round of a writer/reviewer loop (1 outside loops) */
  @Column({ type: "int", unsigned: true, default: 1 })
  round: number;

  /**
   * ok, rejected (a verifier found problems), failed (it threw; it runs again when the run goes on),
   * running (a tool loop in the middle), awaiting_approval or paused (it waits for a person)
   */
  @Column({ type: "varchar", length: 30 })
  status: string;

  /** Short masked summary of the result (the beginning of the output, or the problems found) */
  @Column({ type: "text", nullable: true })
  summary: string | null;

  /** What the agent received (the user message of the step; never the system prompt) */
  @Column({ type: "mediumtext", nullable: true })
  input: string | null;

  /** The checkpoint as JSON: the output of the step, or the state of its tool loop while it runs */
  @Column({ type: "mediumtext", nullable: true })
  output: string | null;

  /** The tools the step called (JSON: name, arguments, status, result sent to the model) */
  @Column({ type: "mediumtext", nullable: true })
  tool_calls: string | null;

  @Column({ type: "varchar", length: 50, nullable: true, default: null })
  provider: string | null;

  @Column({ type: "varchar", length: 150, nullable: true, default: null })
  model: string | null;

  /** The prompt of the registry of its agent ("support.reply"), when it used one */
  @Column({ type: "varchar", length: 150, nullable: true, default: null })
  prompt_key: string | null;

  /** The version of that prompt (a run that goes on uses it again) */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  prompt_version: number | null;

  @Column({ type: "int", unsigned: true, default: 0 })
  input_tokens: number;

  @Column({ type: "int", unsigned: true, default: 0 })
  output_tokens: number;

  /** AI credits charged to the calls of this step */
  @Column({ type: "int", unsigned: true, default: 0 })
  credits: number;

  @Column({ type: "int", unsigned: true, default: 0 })
  duration_ms: number;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
