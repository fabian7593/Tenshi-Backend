import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * How much of a metric an owner used in one period (table usage_counters): one row per owner, metric
 * and period ("2026-W48" for a week, "2026-11-24" for a day, "2026-11" for a month, "all" for a
 * metric that never resets). The owner is the user, or in multi-tenant mode the organization.
 * The quota service adds to it with one guarded UPDATE, so two requests at the same time can never
 * go over the limit (see tenshi/billing/QuotaRepository.ts).
 */
@Entity("usage_counters")
@Index("IDX_usage_counters_owner_metric_period", ["owner_id", "metric", "period_key"], { unique: true })
export class UsageCounter {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** The user (single mode) or the organization (multi-tenant mode) */
  @Column({ type: "varchar", length: 100 })
  owner_id: string;

  /** B1, multi-tenant: the organization (null in single mode) */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  @Column({ type: "varchar", length: 100 })
  metric: string;

  @Column({ type: "varchar", length: 20 })
  period_key: string;

  @Column({ type: "int", unsigned: true, default: 0 })
  count: number;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
