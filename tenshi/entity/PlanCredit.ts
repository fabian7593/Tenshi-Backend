import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { bigintAsNumber } from "tenshi/entity/Payment";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * The credits a plan includes in each period (table plan_credits). only keeps them: the
 * credits of the AI give them when a period starts (event billing.period_started).
 * credit_type names the pool ("ai" by default), so a plan could include more than one kind.
 */
@Entity("plan_credits")
@Index("IDX_plan_credits_plan_type", ["plan_id", "credit_type"], { unique: true })
export class PlanCredit {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "int", unsigned: true })
  plan_id: number;

  @Column({ type: "varchar", length: 50, default: "ai" })
  credit_type: string;

  /** How many credits each period of the subscription gives (an integer) */
  @Column({ type: "bigint", unsigned: true, transformer: bigintAsNumber })
  credits: number;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
