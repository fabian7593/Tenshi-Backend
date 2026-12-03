import { Entity, PrimaryColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * A chat of one user (table ai_conversations). Its messages are in ai_messages.
 * The id is a random UUID made by the application, so ids cannot be guessed one after the other.
 */
@Entity("ai_conversations")
@Index("IDX_ai_conversations_user", ["user_id", "updated_date"])
@Index("IDX_ai_conversations_tenant", ["tenant_id"])
export class AiConversation {
  @PrimaryColumn({ type: "varchar", length: 36 })
  id: string;

  /** The owner: only this user (and the super admin) can read or continue it */
  @Column({ type: "varchar", length: 100 })
  user_id: string;

  /** F1, multi-tenant: the organization the conversation was started in (null in single mode) */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  /** The first words of the first message */
  @Column({ type: "varchar", length: 200 })
  title: string;

  /** The AI profile the conversation uses */
  @Column({ type: "varchar", length: 50 })
  profile: string;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
