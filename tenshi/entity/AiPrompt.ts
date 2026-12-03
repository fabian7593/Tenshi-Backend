import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * A prompt of the registry (table ai_prompts, module prompts): a key such as
 * "support.reply" that the code asks for (prompts.get("support.reply")), and which of its versions
 * answers. Made with npm run tenshi generate module AiPrompt, then adapted.
 *
 *  - active_version_id: the version every call uses;
 *  - previous_version_id: the one that was active before the last change (POST /prompts/:key/rollback
 *    goes back to it in one step);
 *  - experiment_*: an A/B test, a part of the calls use the version B (experiment_version_id): the
 *    calls of experiment_percent % of the users, or the users the feature flag experiment_flag is on for.
 */
@Entity("ai_prompts")
@Index("UQ_ai_prompts_key", ["key"], { unique: true })
export class AiPrompt {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** Lowercase words split by dots ("support.reply") */
  @Column({ type: "varchar", length: 150 })
  key: string;

  @Column({ type: "text", nullable: true, default: null })
  description: string | null;

  /** ai_prompt_versions.id of the version in use (null: no published version yet) */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  active_version_id: number | null;

  /** ai_prompt_versions.id of the version active before the last change (what a rollback activates) */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  previous_version_id: number | null;

  /** A/B: ai_prompt_versions.id of the version B (null: no experiment) */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  experiment_version_id: number | null;

  /** A/B: the percent (0 to 100) of the users that get the version B (when experiment_flag is empty) */
  @Column({ type: "int", unsigned: true, default: 0 })
  experiment_percent: number;

  /** A/B: a feature flag of FEATURE_FLAGS; when set, the users it is on for get the version B */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  experiment_flag: string | null;

  /** The user who created the prompt (null: a seed file) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  user_id: string | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  updated_date: Date | null;
}
