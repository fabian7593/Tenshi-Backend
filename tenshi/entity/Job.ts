import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/** The states of a job (see tenshi/queue/JobQueue.ts). */
export type JobStatus = "pending" | "running" | "succeeded" | "failed" | "dead" | "canceled";

/**
 * One job of the durable queue (table jobs).
 *
 *   pending    waits for a worker (run_at says from when)
 *   running    a worker has it until locked_until (its "lease"); a worker that dies loses it then
 *   failed     the last attempt failed; it runs again at run_at (exponential backoff)
 *   succeeded  done
 *   dead       every attempt failed (max_attempts): an admin can retry it (POST /jobs/:id/retry)
 *   canceled   an admin canceled it before it ran
 *
 * The payload is JSON with ids and small facts (never passwords or tokens: admins can read it).
 * idempotency_key is unique: enqueueing the same key twice gives the same job.
 */
@Entity("jobs")
@Index("IDX_jobs_status_run_at", ["status", "run_at"])
@Index("IDX_jobs_type", ["type"])
@Index("IDX_jobs_idempotency_key", ["idempotency_key"], { unique: true })
@Index("IDX_jobs_user", ["user_id", "id"])
@Index("IDX_jobs_organization", ["organization_id", "id"])
export class Job {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** A group of jobs, for the listings ("default", "email", "webhooks"...) */
  @Column({ type: "varchar", length: 50, default: "default" })
  queue: string;

  /** What to do: the name of a registered handler ("email.send", "webhook.deliver"...) */
  @Column({ type: "varchar", length: 100 })
  type: string;

  /** The data of the job as JSON */
  @Column({ type: "mediumtext" })
  payload: string;

  @Column({ type: "varchar", length: 20, default: "pending" })
  status: JobStatus;

  @Column({ type: "int", unsigned: true, default: 0 })
  attempts: number;

  @Column({ type: "int", unsigned: true, default: 5 })
  max_attempts: number;

  /** Not before this time */
  @Column({ type: "datetime" })
  run_at: Date;

  /** The worker that has it while it runs, and the one that ran it last ("host:pid:random") */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  locked_by: string | null;

  /** The end of the lease of that worker */
  @Column({ type: "datetime", nullable: true, default: null })
  locked_until: Date | null;

  /** The error of the last failed attempt (masked, shortened) */
  @Column({ type: "text", nullable: true })
  last_error: string | null;

  @Column({ type: "varchar", length: 150, nullable: true, default: null })
  idempotency_key: string | null;

  /** Who started it (My tasks); null for the jobs of the system (emails, webhooks) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  user_id: string | null;

  /** The company it was started in (multi-tenant); null outside one */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  organization_id: string | null;

  /** What it is about, in words for the person ("customers.csv") */
  @Column({ type: "varchar", length: 200, nullable: true, default: null })
  title: string | null;

  /** "failed" when the job ended well but its work failed as a whole (an import whose file had no column it needs) */
  @Column({ type: "varchar", length: 20, nullable: true, default: null })
  outcome: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;

  /** When it succeeded, died or was canceled */
  @Column({ type: "datetime", nullable: true, default: null })
  finished_at: Date | null;
}
