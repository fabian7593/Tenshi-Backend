import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * Spec 130 (5.10): the chat for the customers of one company (table customer_chat_settings, module customer_chat), the visitors of its
 * website who have no account. One row per space, the same owner as the sources and the credits (tenshi/ai/rag/RagSpace.ts): a company
 * ("org:<id>") in multi-tenant mode, the account in single mode.
 */
@Entity("customer_chat_settings")
@Index("IDX_customer_chat_settings_space", ["space"], { unique: true })
@Index("IDX_customer_chat_settings_key", ["public_key"], { unique: true })
@Index("IDX_customer_chat_settings_tenant", ["tenant_id"])
export class CustomerChatSettings {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** The organization the row belongs to (multi-tenant) */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  /** Whose chat it is: "org:<id>" or, in single mode, the id of the account */
  @Column({ type: "varchar", length: 120 })
  space: string;

  /** Single mode: the account whose chat it is (the per-user move of tenancy:to-multi reads it); multi: who turned it on first */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  user_id: string | null;

  /** Who changed it last */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  changed_by: string | null;

  @Column({ type: "tinyint", width: 1, default: 0, transformer: booleanTinyint })
  enabled: boolean;

  /** The first message a visitor reads (null: the one of the web, in the language of the visitor) */
  @Column({ type: "varchar", length: 300, nullable: true, default: null })
  greeting: string | null;

  /** The color of the button and the header ("#0f766e"); null: the one of the brand */
  @Column({ type: "varchar", length: 7, nullable: true, default: null })
  color: string | null;

  /** "all": every source of the company; "chosen": only the documents of source_ids */
  @Column({ type: "varchar", length: 10, default: "all" })
  sources: string;

  /** The documents it may read when sources is "chosen" (a JSON list of ids of rag_documents of the same space) */
  @Column({ type: "text" })
  source_ids: string;

  /** The websites where the widget may open ("https://www.example.com"), a JSON list */
  @Column({ type: "text" })
  origins: string;

  /** Whether the page of its own (on the domain of the application) answers too: for a company without a website */
  @Column({ type: "tinyint", width: 1, default: 1, transformer: booleanTinyint })
  hosted_page: boolean;

  /** Public by design: it is written in the line pasted on the website. It only opens this chat, from the listed websites */
  @Column({ type: "varchar", length: 40 })
  public_key: string;

  /** The conversations of a month the company allows itself (null: as many as the plan) */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  monthly_limit: number | null;

  /** The websites that opened the line of this chat, and when ([{ origin, date }], a JSON list): the screen of the company says what is missing */
  @Column({ type: "text", nullable: true, default: null })
  seen: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
