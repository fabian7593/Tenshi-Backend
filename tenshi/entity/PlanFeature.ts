import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * A feature flag a plan includes (table plan_features): on for the owners of the plan (see
 * tenshi/features/FeatureFlags.ts; FEATURE_FLAGS.<name>.ENABLED = false still turns it off for all).
 */
@Entity("plan_features")
@Index("IDX_plan_features_plan_feature", ["plan_id", "feature"], { unique: true })
export class PlanFeature {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "int", unsigned: true })
  plan_id: number;

  @Column({ type: "varchar", length: 100 })
  feature: string;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
