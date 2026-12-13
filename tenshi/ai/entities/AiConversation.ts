import { Entity, PrimaryColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * A chat of one user (table ai_conversations). Its messages are in ai_messages.
 * The id is a random UUID made by the application, so ids cannot be guessed one after the other.
 */
@Entity("ai_conversations")
@Index("IDX_ai_conversations_user", ["user_id", "updated_date"])
@Index("IDX_ai_conversations_tenant", ["tenant_id"])
@Index("IDX_ai_conversations_shared", ["tenant_id", "shared_with", "shared_date"])
export class AiConversation {
  @PrimaryColumn({ type: "varchar", length: 36 })
  id: string;

  /** The owner: only this user (and the super admin) can read or continue it; 3.1.11: the people it is shared with read it */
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

  /**
   * 3.1.11: who reads it besides its owner: "none", "organization" (every member of its organization) or "people"
   * (ai_conversation_shares). Read only: each one goes on in their own copy.
   */
  @Column({ type: "varchar", length: 20, default: "none" })
  shared_with: string;

  /** When it was shared (null while it is not) */
  @Column({ type: "datetime", nullable: true, default: null })
  shared_date: Date | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
