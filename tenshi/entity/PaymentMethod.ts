import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * 2.1x. A saved payment method of a payer (table payment_methods, module payments): what the provider keeps (a ref, never a card
 * number) and what the screens show (brand, last 4, expiry, wallet). One owner (the organization in multi-tenant mode, the user in
 * single mode) has at most one "principal" and one "backup": the unique index (owner_id, role) says it to the database too (a row
 * without a role, or removed, has role NULL, and MariaDB allows many NULLs in a unique index).
 *
 * A row is "pending" from POST /me/payment_methods until POST /me/payment_methods/:id/confirm reads it at the provider; only an
 * "active" row is a method. Removing one keeps the row (removed_at) for the audit and the history; it never comes back.
 */
@Entity("payment_methods")
@Index("IDX_payment_methods_owner_role", ["owner_id", "role"], { unique: true })
@Index("IDX_payment_methods_idempotency", ["idempotency_key"], { unique: true })
@Index("IDX_payment_methods_ref", ["provider", "provider_ref"])
@Index("IDX_payment_methods_user", ["user_id"])
export class PaymentMethod {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** The billing owner: the organization (multi) or the user (single) */
  @Column({ type: "varchar", length: 100 })
  owner_id: string;

  /** Multi-tenant: the organization; null in single mode */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  organization_id: string | null;

  /** Who added it */
  @Column({ type: "varchar", length: 100 })
  user_id: string;

  /** "stripe", "tilopay", "fake" */
  @Column({ type: "varchar", length: 30 })
  provider: string;

  /** What the provider charges (Stripe pm_..., Tilopay "<token>|<email>"); null while pending. Never card data */
  @Column({ type: "varchar", length: 255, nullable: true, default: null })
  provider_ref: string | null;

  /** The customer at the provider (Stripe cus_...), when it has one */
  @Column({ type: "varchar", length: 255, nullable: true, default: null })
  provider_customer_ref: string | null;

  /** The setup started at the provider (Stripe seti_...), read by the confirmation */
  @Column({ type: "varchar", length: 255, nullable: true, default: null })
  setup_ref: string | null;

  /** What the front end does to finish adding it (JSON of the next action), answered again to the same Idempotency-Key; null once confirmed */
  @Column({ type: "text", nullable: true, default: null })
  next_action: string | null;

  /** "pending" (being added at the provider) or "active" */
  @Column({ type: "varchar", length: 10, default: "pending" })
  status: "pending" | "active";

  /** "card", or "wallet" when it came from Apple Pay or Google Pay */
  @Column({ type: "varchar", length: 10, nullable: true, default: null })
  type: "card" | "wallet" | null;

  @Column({ type: "varchar", length: 30, nullable: true, default: null })
  brand: string | null;

  @Column({ type: "varchar", length: 4, nullable: true, default: null })
  last4: string | null;

  @Column({ type: "tinyint", unsigned: true, nullable: true, default: null })
  exp_month: number | null;

  @Column({ type: "smallint", unsigned: true, nullable: true, default: null })
  exp_year: number | null;

  /** "apple_pay", "google_pay" or null */
  @Column({ type: "varchar", length: 20, nullable: true, default: null })
  wallet: "apple_pay" | "google_pay" | null;

  /** "principal", "backup" or null (a plain saved method, or a removed one) */
  @Column({ type: "varchar", length: 10, nullable: true, default: null })
  role: "principal" | "backup" | null;

  /** "<user id>:<Idempotency-Key>" of the POST that started it */
  @Column({ type: "varchar", length: 150, nullable: true, default: null })
  idempotency_key: string | null;

  @Column({ type: "char", length: 64, nullable: true, default: null })
  request_hash: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  removed_at: Date | null;
}
