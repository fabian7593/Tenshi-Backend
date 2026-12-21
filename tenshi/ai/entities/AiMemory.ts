import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * Phase 4 (spec 130, d16 to d19): one thing the AI remembers about a person, from one conversation to the next (table ai_memories).
 * It belongs to the person AND to the company where it was kept: a person who works in two companies has two separate memories, and
 * nothing of one ever reaches the other. The chat adds them to the instructions of each question (AIMemoryService), so any model reads
 * them: changing the model keeps the memory.
 */
@Entity("ai_memories")
@Index("IDX_ai_memories_owner", ["user_id", "tenant_id"])
@Index("IDX_ai_memories_message", ["user_id", "message_id"])
export class AiMemory {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** The company where it was kept (null without companies, or for a person outside any company) */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  /** The person it is about: only they read, change or delete it */
  @Column({ type: "varchar", length: 100 })
  user_id: string;

  /** One short fact, at most AI.MEMORY.MAX_CHARS_PER_ITEM characters ("Prefers the reports by week") */
  @Column({ type: "varchar", length: 1000 })
  text: string;

  /** "asked" (the person said "remember that…" or pressed "Remember this"), "automatic" (the AI proposed it) or "edited" (changed by hand) */
  @Column({ type: "varchar", length: 10 })
  source: string;

  /** The conversation it came from (null: written in the list by hand) */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  conversation_id: string | null;

  /** The answer it came from (ai_messages.id): the chat shows "Remembered: …" under it */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  message_id: number | null;

  /** The AI credits the call that proposed it cost (automatic only; 0 otherwise) */
  @Column({ type: "int", unsigned: true, default: 0 })
  credits: number;

  /** How many questions it went with: the most used go first when not all of them fit */
  @Column({ type: "int", unsigned: true, default: 0 })
  use_count: number;

  @Column({ type: "datetime", nullable: true, default: null })
  last_used_date: Date | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
