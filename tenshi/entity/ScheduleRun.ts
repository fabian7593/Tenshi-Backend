import { Entity, PrimaryColumn, Column, Index } from "typeorm";

/** 3.1.26: each time of a schedule (table schedule_runs): how it ended, why, and the page with its result. SCHEDULES.HISTORY_DAYS keeps them. */
@Entity("schedule_runs")
@Index("IDX_schedule_runs_schedule", ["schedule_id", "created_date"])
export class ScheduleRun {
  @PrimaryColumn({ type: "varchar", length: 36 })
  id: string;

  @Column({ type: "int", unsigned: true })
  schedule_id: number;

  /** queued, running, done, waiting (an approval), failed or skipped */
  @Column({ type: "varchar", length: 10 })
  status: string;

  /** Why it did not end well (SCHEDULE_REASONS) */
  @Column({ type: "varchar", length: 20, nullable: true, default: null })
  reason: string | null;

  /** The page of the front end with the result ("/ai/chat/<id>", "/reports/7") */
  @Column({ type: "varchar", length: 300, nullable: true, default: null })
  link: string | null;

  /** What waits for the approval (the run of the AI) */
  @Column({ type: "varchar", length: 64, nullable: true, default: null })
  ref: string | null;

  @Column({ type: "int", unsigned: true, default: 0 })
  credits: number;

  /** Whether the person asked for it now ("Run now"), instead of its hour */
  @Column({ type: "tinyint", width: 1, default: 0 })
  by_hand: boolean;

  /** With thousandths: two times of the same second keep their order */
  @Column({ type: "datetime", precision: 3, default: () => "CURRENT_TIMESTAMP(3)" })
  created_date: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  finished_date: Date | null;
}
