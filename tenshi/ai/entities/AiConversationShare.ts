import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * 3.1.11: one person a conversation is shared with (table ai_conversation_shares), when its owner chose "people"
 * (ai_conversations.shared_with). Sharing with the whole organization needs no rows.
 */
@Entity("ai_conversation_shares")
@Index("IDX_ai_conversation_shares_conversation_user", ["conversation_id", "user_id"], { unique: true })
@Index("IDX_ai_conversation_shares_user", ["user_id"])
export class AiConversationShare {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** ai_conversations.id */
  @Column({ type: "varchar", length: 36 })
  conversation_id: string;

  /** Who may read it (a member of the organization of the conversation) */
  @Column({ type: "varchar", length: 100 })
  user_id: string;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;
}
