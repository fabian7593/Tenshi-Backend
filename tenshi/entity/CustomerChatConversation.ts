import { Entity, PrimaryColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * Spec 130 (5.10): one conversation of a visitor with the chat for the customers of a company (module customer_chat). The visitor has
 * no account: the browser keeps a random token and only its sha256 is here. The company reads its conversations and deletes them; they
 * go by themselves CUSTOMER_CHAT.KEEP_DAYS after the last message.
 */
@Entity("customer_chat_conversations")
@Index("IDX_customer_chat_conversations_space", ["space", "created_date"])
@Index("IDX_customer_chat_conversations_visitor", ["visitor_hash"])
@Index("IDX_customer_chat_conversations_last", ["last_date"])
@Index("IDX_customer_chat_conversations_tenant", ["tenant_id"])
export class CustomerChatConversation {
  @PrimaryColumn({ type: "varchar", length: 36 })
  id: string;

  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  /** The space of its settings (customer_chat_settings.space) */
  @Column({ type: "varchar", length: 120 })
  space: string;

  /** The sha256 of the token the browser of the visitor keeps (never the token) */
  @Column({ type: "char", length: 64 })
  visitor_hash: string;

  /** The language of the browser of the visitor */
  @Column({ type: "varchar", length: 10, default: "en" })
  language: string;

  /** Where it was opened: a website of the company ("https://www.example.com") or "hosted" (its own page) */
  @Column({ type: "varchar", length: 200, nullable: true, default: null })
  origin: string | null;

  /** The messages the visitor wrote */
  @Column({ type: "int", unsigned: true, default: 0 })
  messages: number;

  /** Whether it counts for the conversations of the month (0: it opened when the month was used up, only to leave an email) */
  @Column({ type: "tinyint", width: 1, default: 1, transformer: booleanTinyint })
  counted: boolean;

  /** The email the visitor left to be written to (null: none) */
  @Column({ type: "varchar", length: 254, nullable: true, default: null })
  email: string | null;

  @Column({ type: "datetime", nullable: true, default: null })
  email_date: Date | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  last_date: Date;
}
