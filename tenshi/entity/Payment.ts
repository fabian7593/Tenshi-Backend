import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/** BIGINT columns come back as text from the driver: numbers in the entity (amounts fit easily). */
export const bigintAsNumber = {
  to: (value: number | null | undefined) => value,
  from: (value: string | number | null) => (value === null || value === undefined ? null : Number(value)),
};

/**
 * One payment (table payments), whatever the provider and the flow:
 *   direct     the front end tokenizes the card with the provider's library, the backend charges
 *   redirect   the customer pays on the provider's hosted page; a webhook confirms it
 *   embedded   the provider's iframe or widget inside the front end; a webhook confirms it
 *   manual     SINPE Movil or a bank transfer: the customer uploads a proof, an admin approves it
 *
 * The amount is always set by the server (the price of a plan), in minor units (cents) as BIGINT,
 * never a decimal number. The status only changes through tenshi/payments/PaymentStateMachine.ts.
 * No card number is ever stored or seen here (PCI: the providers tokenize them in the browser).
 */
@Entity("payments")
@Index("IDX_payments_reference", ["reference"], { unique: true })
@Index("IDX_payments_idempotency_key", ["idempotency_key"], { unique: true })
@Index("IDX_payments_provider_payment", ["provider", "provider_payment_id"])
@Index("IDX_payments_user", ["user_id", "created_date"])
@Index("IDX_payments_status_created", ["status", "created_date"])
@Index("IDX_payments_price", ["price_id"])
@Index("IDX_payments_succeeded", ["succeeded_at"])
export class Payment {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** Our public reference ("PAY-7F3K9Q2M"): the order number sent to the provider and the reference of a manual payment */
  @Column({ type: "varchar", length: 40 })
  reference: string;

  @Column({ type: "varchar", length: 100 })
  user_id: string;

  /** Minor units of currency (700 = US$7.00) */
  @Column({ type: "bigint", unsigned: true, transformer: bigintAsNumber })
  amount: number;

  /** ISO 4217 */
  @Column({ type: "char", length: 3 })
  currency: string;

  /** pending, requires_action, succeeded, failed, canceled, partially_refunded, refunded */
  @Column({ type: "varchar", length: 30 })
  status: string;

  /** direct, redirect, embedded, manual */
  @Column({ type: "varchar", length: 20 })
  flow: string;

  /** fake, stripe, paypal, tilopay, manual */
  @Column({ type: "varchar", length: 30 })
  provider: string;

  /** The id of the payment at the provider (PaymentIntent, PayPal order, checkout session...) */
  @Column({ type: "varchar", length: 255, nullable: true, default: null })
  provider_payment_id: string | null;

  /** Unique: the same request sent twice creates one payment */
  @Column({ type: "varchar", length: 150 })
  idempotency_key: string;

  /** SHA-256 of what was asked with the idempotency key: the same key with another request is refused (422) */
  @Column({ type: "char", length: 64, nullable: true, default: null })
  request_hash: string | null;

  /** "subscription" (a plan bought), "renewal" (the next period of a subscription) or "one_time" */
  @Column({ type: "varchar", length: 30, default: "one_time" })
  purpose: string;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  subscription_id: number | null;

  /** The code of the plan this payment is for (table plans) */
  @Column({ type: "varchar", length: 50, nullable: true, default: null })
  plan_code: string | null;

  /** The price it charged (table plan_prices; a used price is never edited, it is archived) */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  price_id: number | null;

  /** 2.1r: the seats it pays (of a per-seat price: the receipt says "5 seats x 7.00"), or the seats after a change; null = not sold by seat */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  quantity: number | null;

  /** B1, multi-tenant: the organization whose subscription it pays (null in single mode) */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  organization_id: string | null;

  /** The coupon redemption applied to it (table coupon_redemptions) */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  coupon_redemption_id: number | null;

  /** What the coupon took off, in minor units (amount is what was charged) */
  @Column({ type: "bigint", unsigned: true, default: 0, transformer: bigintAsNumber })
  discount_amount: number;

  @Column({ type: "bigint", unsigned: true, default: 0, transformer: bigintAsNumber })
  amount_refunded: number;

  @Column({ type: "varchar", length: 500, nullable: true, default: null })
  failure_reason: string | null;

  /** What the front end must do next, as JSON (redirect, embedded, authenticate, manual_instructions) */
  @Column({ type: "text", nullable: true })
  next_action: string | null;

  /** Extra data as JSON (small facts only) */
  @Column({ type: "text", nullable: true })
  metadata: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  succeeded_at: Date | null;
}
