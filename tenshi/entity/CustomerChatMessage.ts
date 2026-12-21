import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * Spec 130 (5.10): one message of a conversation of the chat for the customers (module customer_chat). kind says what the chat did:
 *   question        what the visitor wrote
 *   answer          an answer from the sources of the company
 *   unknown         the sources do not say it (the chat offered to leave an email)
 *   out_of_bounds   the rules of the company stopped the question or the answer (content: the message of the rules)
 *   unavailable     the plan, the monthly limit or the credits did not allow an answer (nothing was charged)
 *   limit           the conversation reached CUSTOMER_CHAT.MAX_MESSAGES_PER_CONVERSATION
 */
@Entity("customer_chat_messages")
@Index("IDX_customer_chat_messages_conversation", ["conversation_id", "id"])
@Index("IDX_customer_chat_messages_tenant", ["tenant_id"])
export class CustomerChatMessage {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 36 })
  conversation_id: string;

  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  /** "visitor" or "assistant" */
  @Column({ type: "varchar", length: 10 })
  role: string;

  @Column({ type: "varchar", length: 20 })
  kind: string;

  @Column({ type: "text" })
  content: string;

  /** The credits the answer cost the company */
  @Column({ type: "int", unsigned: true, default: 0 })
  credits: number;

  @Column({ type: "datetime", precision: 3, default: () => "CURRENT_TIMESTAMP(3)" })
  created_date: Date;
}
