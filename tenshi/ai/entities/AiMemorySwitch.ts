import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * Phase 4 (d19): the switches of the memory across conversations (table ai_memory_switches). One row per choice that was made:
 *
 *   scope "company"  subject "org:<id>"                  the company turns the memory on or off for its people (on when there is no row)
 *   scope "person"   subject "<user id>"                 the person turns it on for themselves (off when there is no row)
 *   scope "chat"     subject "<user id>:<conversation>"  one chat of the person does not use the memory (private)
 *
 * The subject of a chat starts with its owner, so nobody can mark the conversation of another person.
 */
@Entity("ai_memory_switches")
@Index("IDX_ai_memory_switches_scope_subject", ["scope", "subject"], { unique: true })
export class AiMemorySwitch {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 10 })
  scope: string;

  @Column({ type: "varchar", length: 150 })
  subject: string;

  /** On (1) or off (0); for a chat, 0 means private */
  @Column({ type: "tinyint", width: 1, default: 1 })
  enabled: boolean;

  /** Who changed it last (null once that person is erased) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  updated_by: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
