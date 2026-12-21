import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * An address that receives the outgoing webhooks of some events (table webhook_endpoints): a "destination" on the screens.
 *
 * Whose it is (phase 4):
 *  - organization_id set: a destination of that company, managed by its owner and admins (webhook.manage); it receives only the events
 *    of that company. user_id is who created it;
 *  - organization_id null and the creator is the super admin: a destination of the platform, it receives the events of every company;
 *  - organization_id null otherwise (a SaaS without companies): a destination of the person, it receives only the events about them.
 *
 * The secret that signs the deliveries is stored encrypted (SecretBox with WEBHOOKS.ENCRYPTION_KEY): it is shown once, when the
 * destination is created or the secret is changed. "events" is a JSON list of event names ("payment.succeeded"...), or ["*"] for every
 * event of WEBHOOKS.EVENTS. is_active false = paused; off_reason "failures" = it paused by itself after WEBHOOKS.PAUSE_AFTER_FAILURES
 * deliveries failed in a row.
 */
@Entity("webhook_endpoints")
@Index("IDX_webhook_endpoints_user", ["user_id"])
@Index("IDX_webhook_endpoints_organization", ["organization_id"])
export class WebhookEndpoint {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** Who created it (users.id); the owner of a destination without a company */
  @Column({ type: "varchar", length: 100 })
  user_id: string;

  /** Phase 4: the company it belongs to (multi-tenant); null for the platform and for a person without companies */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  organization_id: string | null;

  @Column({ type: "varchar", length: 2000 })
  url: string;

  @Column({ type: "varchar", length: 250, nullable: true, default: null })
  description: string | null;

  /** The signing secret, encrypted ("v1.<iv>.<tag>.<data>") */
  @Column({ type: "varchar", length: 500 })
  secret_encrypted: string;

  /** JSON list of event names */
  @Column({ type: "text" })
  events: string;

  @Column({ type: "tinyint", default: 1, transformer: booleanTinyint })
  is_active: boolean;

  /** Phase 4: why Tenshi paused it ("failures"); null when it is on, or a person paused it */
  @Column({ type: "varchar", length: 20, nullable: true, default: null })
  off_reason: string | null;

  /** Phase 4: deliveries that ended failed in a row (after their retries); a delivery that arrives sets it back to 0 */
  @Column({ type: "int", unsigned: true, default: 0 })
  consecutive_failures: number;

  /** Phase 4: when the current failures began (the first attempt that failed); null while it works */
  @Column({ type: "datetime", nullable: true, default: null })
  failing_since: Date | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
