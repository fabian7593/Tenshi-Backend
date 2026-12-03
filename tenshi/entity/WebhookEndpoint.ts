import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * An address that receives the outgoing webhooks of some events (table webhook_endpoints).
 *
 * The secret that signs the deliveries is stored encrypted (SecretBox with WEBHOOKS.ENCRYPTION_KEY):
 * the owner sees it once, when the endpoint is created or the secret is rotated. "events" is a JSON
 * list of event names ("payment.succeeded"...), or ["*"] for every event of WEBHOOKS.EVENTS.
 * An endpoint of a user that is not the administrator only receives the events of that user.
 */
@Entity("webhook_endpoints")
@Index("IDX_webhook_endpoints_user", ["user_id"])
export class WebhookEndpoint {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** The owner (users.id) */
  @Column({ type: "varchar", length: 100 })
  user_id: string;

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

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
