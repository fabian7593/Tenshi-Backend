import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * One event a payment provider sent to POST /payments/webhooks/:provider (table payment_events).
 *
 * (provider, provider_event_id) is unique: a provider that sends the same event twice (they all
 * retry) gets "already received" and the event is processed only once. The webhook answers at once
 * and the work runs in the queue (job "payments.process_event").
 *   received   stored, waiting for the queue
 *   processed  applied to its payment
 *   ignored    nothing to do (unknown payment, a state the payment already passed)
 *   failed     the processing failed (the job retries it)
 */
@Entity("payment_events")
@Index("IDX_payment_events_provider_event", ["provider", "provider_event_id"], { unique: true })
@Index("IDX_payment_events_payment", ["payment_id"])
export class PaymentEvent {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 30 })
  provider: string;

  @Column({ type: "varchar", length: 255 })
  provider_event_id: string;

  /** The type the provider gave ("payment_intent.succeeded", "PAYMENT.CAPTURE.COMPLETED"...) */
  @Column({ type: "varchar", length: 100 })
  type: string;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  payment_id: number | null;

  @Column({ type: "varchar", length: 20, default: "received" })
  status: string;

  /** What Tenshi read from the event (ids, status, amounts), as JSON. Never the raw body */
  @Column({ type: "text", nullable: true })
  summary: string | null;

  @Column({ type: "varchar", length: 500, nullable: true, default: null })
  error: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  received_at: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  processed_at: Date | null;
}
