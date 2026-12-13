import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * 3.1.10: what a person said of one answer of the AI (table ai_feedback): useful or not, why (a reason of
 * AI.FEEDBACK.REASONS) and a comment. It keeps the model, the level and the version of the prompt that wrote
 * the answer, so the evaluations and the A/B tests of the prompts compare them. One per person and answer.
 */
@Entity("ai_feedback")
@Index("IDX_ai_feedback_message_user", ["message_id", "user_id"], { unique: true })
@Index("IDX_ai_feedback_organization", ["organization_id", "created_date"])
@Index("IDX_ai_feedback_prompt", ["prompt_key", "prompt_version"])
@Index("IDX_ai_feedback_created", ["created_date"])
export class AiFeedback {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** ai_messages.id: the answer */
  @Column({ type: "int", unsigned: true })
  message_id: number;

  /** ai_conversations.id */
  @Column({ type: "varchar", length: 36 })
  conversation_id: string;

  /** Who said it */
  @Column({ type: "varchar", length: 100 })
  user_id: string;

  /** The active organization when it was said (multi-tenant), else null */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  organization_id: string | null;

  @Column({ type: "tinyint", width: 1, transformer: booleanTinyint })
  useful: boolean;

  /** A reason of AI.FEEDBACK.REASONS (only when it was not useful), else null */
  @Column({ type: "varchar", length: 30, nullable: true, default: null })
  reason: string | null;

  @Column({ type: "text", nullable: true, default: null })
  comment: string | null;

  /** What wrote the answer (copied from the message): the provider, the model, the level, the prompt and its version */
  @Column({ type: "varchar", length: 50, nullable: true, default: null })
  provider: string | null;

  @Column({ type: "varchar", length: 150, nullable: true, default: null })
  model: string | null;

  @Column({ type: "varchar", length: 20, nullable: true, default: null })
  tier: string | null;

  @Column({ type: "varchar", length: 150, nullable: true, default: null })
  prompt_key: string | null;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  prompt_version: number | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
