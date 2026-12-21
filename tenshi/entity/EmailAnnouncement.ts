import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * Phase 4 (step 6): an announcement of the platform (table email_announcements). The super admin writes it once per language and
 * sends it to everyone, to the people of some plans or to the people of some companies; the queue sends it (job
 * "email.announcement"). It is news: who unsubscribed (or did not give EMAIL.ANNOUNCEMENT_CONSENT) never gets it.
 */
@Entity("email_announcements")
@Index("IDX_email_announcements_created", ["created_date"])
export class EmailAnnouncement {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** The texts by language, JSON: { "en": { "subject": "...", "body": "..." }, "es": { ... } } */
  @Column({ type: "text" })
  texts: string;

  /** everyone, plans or companies */
  @Column({ type: "varchar", length: 20 })
  audience: string;

  /** The plan codes or the company ids of the audience, JSON (an array; [] for everyone) */
  @Column({ type: "text" })
  audience_ids: string;

  /** queued, sending, sent or failed */
  @Column({ type: "varchar", length: 10, default: "queued" })
  status: string;

  /** How many people it was going to reach when it was sent (the number of the confirmation) */
  @Column({ type: "int", unsigned: true, default: 0 })
  recipients: number;

  /** How many emails were handed to the provider (or to the queue of the emails) */
  @Column({ type: "int", unsigned: true, default: 0 })
  sent: number;

  /** The last user id reached: a retry of the job continues after it, so nobody gets it twice */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  resume_after: string | null;

  /** Who sent it (the super admin) */
  @Column({ type: "varchar", length: 100 })
  created_by: string;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  finished_date: Date | null;
}
