import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * A quota of a plan (table plan_limits): how much of [metric] its owners may use per period. The end
 * of the name is the period: "_per_day", "_per_week", "_per_month" (anything else never resets).
 * A metric a plan does not list has no limit. Read by tenshi/billing/QuotaService.ts.
 */
@Entity("plan_limits")
@Index("IDX_plan_limits_plan_metric", ["plan_id", "metric"], { unique: true })
export class PlanLimit {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "int", unsigned: true })
  plan_id: number;

  /** e.g. exports_per_month (a quota per period) or members (a count of what exists now) */
  @Column({ type: "varchar", length: 100 })
  metric: string;

  /** 0 or more */
  @Column({ type: "int", unsigned: true })
  limit_value: number;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
