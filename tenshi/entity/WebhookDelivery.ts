import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/** The states of a delivery. */
export type WebhookDeliveryStatus = "pending" | "retrying" | "succeeded" | "failed" | "canceled";

/**
 * One delivery of one event to one endpoint (table webhook_deliveries): what was sent, how it went
 * (HTTP status, duration, the start of the answer) and how many attempts it took. The attempts run
 * through the queue (job "webhook.deliver"); the answer kept is cut at WEBHOOKS.MAX_RESPONSE_BYTES.
 */
@Entity("webhook_deliveries")
@Index("IDX_webhook_deliveries_endpoint", ["endpoint_id", "created_date"])
@Index("IDX_webhook_deliveries_created", ["created_date"])
export class WebhookDelivery {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "int", unsigned: true })
  endpoint_id: number;

  /** The event name ("payment.succeeded", "webhook.ping") */
  @Column({ type: "varchar", length: 100 })
  event: string;

  /** The id of the event occurrence: the same for every endpoint that got it ("evt_...") */
  @Column({ type: "varchar", length: 64 })
  event_id: string;

  /** The JSON body that is sent (signed) */
  @Column({ type: "mediumtext" })
  payload: string;

  @Column({ type: "varchar", length: 20, default: "pending" })
  status: WebhookDeliveryStatus;

  @Column({ type: "int", unsigned: true, default: 0 })
  attempts: number;

  /** HTTP status of the last attempt (null: no answer) */
  @Column({ type: "int", nullable: true, default: null })
  response_code: number | null;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  duration_ms: number | null;

  /** The start of the last answer */
  @Column({ type: "text", nullable: true })
  response_body: string | null;

  @Column({ type: "varchar", length: 500, nullable: true, default: null })
  last_error: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  delivered_at: Date | null;
}
