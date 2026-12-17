import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * 3.1.26: something a person scheduled (table schedules): what (a task of the AI, a dashboard, or a kind of the SaaS), when, and
 * the most credits each time may use. It is always of one person, in one company: each time it runs with what that person may
 * do at that moment. next_run_at is the only thing the job looks at.
 */
@Entity("schedules")
@Index("IDX_schedules_due", ["active", "next_run_at"])
@Index("IDX_schedules_person", ["space", "user_id"])
export class Schedule {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** Where it runs: "org:<id>" (a company, an agency or a client workspace), or "platform" without one */
  @Column({ type: "varchar", length: 120 })
  space: string;

  @Column({ type: "varchar", length: 100 })
  user_id: string;

  /** "task", "dashboard" or a kind of the SaaS (registerScheduleKind) */
  @Column({ type: "varchar", length: 30 })
  kind: string;

  /** The id of the task or of the dashboard */
  @Column({ type: "varchar", length: 120 })
  target_id: string;

  /** Its title the last time it was read, to show it and to say it in the notices */
  @Column({ type: "varchar", length: 160 })
  title: string;

  /** What the kind needs: the values of the task, the period and the file of the dashboard (JSON) */
  @Column({ type: "text" })
  options: string;

  /** "daily", "weekly" or "monthly" */
  @Column({ type: "varchar", length: 10 })
  frequency: string;

  /** weekly: the days, 1 (Monday) to 7; monthly: the day (JSON) */
  @Column({ type: "varchar", length: 40, default: "[]" })
  days: string;

  /** "18:00", on the clock of time_zone */
  @Column({ type: "varchar", length: 5 })
  time: string;

  @Column({ type: "varchar", length: 64 })
  time_zone: string;

  /** The most credits one time may use (null: it does not spend) */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  max_credits: number | null;

  /** Whether the result is also told by email (in the app it always is) */
  @Column({ type: "tinyint", width: 1, default: 1 })
  email: boolean;

  @Column({ type: "tinyint", width: 1, default: 1 })
  active: boolean;

  /** Why Tenshi turned it off: "failures" or "no_access" (null: it is on, or the person did) */
  @Column({ type: "varchar", length: 20, nullable: true, default: null })
  off_reason: string | null;

  /** How many times in a row it ended badly */
  @Column({ type: "int", unsigned: true, default: 0 })
  failures: number;

  @Column({ type: "datetime" })
  next_run_at: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
