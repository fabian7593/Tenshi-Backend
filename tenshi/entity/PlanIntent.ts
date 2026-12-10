import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * The plan a person chose before paying (table plan_intents, module billing): at most one row per user. It belongs to the PERSON,
 * not to a company (a company may not exist yet when the visitor picks a plan), and it is only a wish: nothing is charged and no
 * subscription exists. created_date is when it was chosen (a replacement sets it again); it expires PLANS.INTENT_TTL_DAYS later.
 * It goes away when a subscription of the person is born or the person picks another plan (see tenshi/billing/PlanIntent.ts).
 */
@Entity("plan_intents")
@Index("IDX_plan_intents_user", ["user_id"], { unique: true })
export class PlanIntent {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 100 })
  user_id: string;

  /** The code of an active, public plan (checked when it was saved) */
  @Column({ type: "varchar", length: 50 })
  plan_code: string;

  /** An active price of that plan, or null (the plan has no chosen price yet) */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  price_id: number | null;

  /** 2.1r: the seats the person chose, for a per-seat price (null: it chose none, or the price is not per seat) */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  quantity: number | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
