import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { bigintAsNumber } from "tenshi/entity/Payment";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/*
    The credits of the AI (module credits; see tenshi/credits/CreditService.ts):

      credit_wallets       one wallet per owner (the user in single mode, the organization in multi-tenant mode)
      credit_ledger        every movement, INSERT ONLY: a row is never edited nor deleted
      credit_reservations  what an AI call holds while it runs (released when it ends, or by a job)
      credit_lots          where the credits came from (a period of the plan, a pack, an adjustment)
                           and how many of them are left: the expiry and the refunds read them

    Credits are whole numbers (BIGINT). The wallet keeps two numbers that the ledger proves:
      balance   = the sum of the amounts of every row that is not a reservation (grant, purchase,
                  consume, refund, expire, adjust)
      reserved  = minus the sum of the reserve and release rows
      available = balance - reserved = the sum of every amount of the ledger. It never goes below 0.
*/

/** The kinds of rows of the ledger. */
export type CreditEntryType = "grant" | "purchase" | "consume" | "refund" | "expire" | "reserve" | "release" | "adjust" | "overage";

/** The wallet of one owner (table credit_wallets; multi-tenant: an entity of the organization). */
@Entity("credit_wallets")
@Index("IDX_credit_wallets_owner", ["owner_type", "owner_id"], { unique: true })
@Index("IDX_credit_wallets_tenant", ["tenant_id"])
export class CreditWallet {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** "user" (single mode) or "organization" (multi-tenant mode) */
  @Column({ type: "varchar", length: 20 })
  owner_type: string;

  @Column({ type: "varchar", length: 100 })
  owner_id: string;

  /** Multi-tenant: the organization (null in single mode) */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  /** Credited minus consumed, expired and refunded (the reservations are not taken off here) */
  @Column({ type: "bigint", unsigned: true, default: 0, transformer: bigintAsNumber })
  balance: number;

  /** The sum of the active reservations */
  @Column({ type: "bigint", unsigned: true, default: 0, transformer: bigintAsNumber })
  reserved: number;

  /** 3.1.27: when who pays was told that the credits ran out; null again when credits come in (so it is told once each time) */
  @Column({ type: "datetime", nullable: true, default: null })
  exhausted_notified_at: Date | null;

  /** When who pays was told that most of the credits are used (CREDITS.LOW_NOTICE_PERCENT); null again when there are enough */
  @Column({ type: "datetime", nullable: true, default: null })
  low_notified_at: Date | null;

  /** The month of the free plan that was already looked at ends here (tenshi/credits/FreePlanCredits.ts); null: never */
  @Column({ type: "datetime", nullable: true, default: null })
  free_until: Date | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}

/**
 * One movement of a wallet (table credit_ledger). INSERT ONLY: no route nor method edits or
 * deletes a row; a correction is a new row of type "adjust" (an admin, always audited).
 */
@Entity("credit_ledger")
@Index("IDX_credit_ledger_idempotency", ["idempotency_key"], { unique: true })
@Index("IDX_credit_ledger_wallet", ["wallet_id", "id"])
@Index("IDX_credit_ledger_tenant", ["tenant_id"])
@Index("IDX_credit_ledger_used_by", ["used_by_organization_id"])
export class CreditLedgerEntry {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "int", unsigned: true })
  wallet_id: number;

  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  /** The client workspace that used credits of the wallet of its agency (TENANCY.SUB_ACCOUNT_CREDITS); null = the owner of the wallet */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  used_by_organization_id: string | null;

  /** grant, purchase, consume, refund, expire, reserve, release or adjust */
  @Column({ type: "varchar", length: 20 })
  type: string;

  /** What the row changes in the available credits (negative: consume, refund, expire, reserve) */
  @Column({ type: "bigint", transformer: bigintAsNumber })
  amount: number;

  /** The balance of the wallet after this row (without the reservations) */
  @Column({ type: "bigint", unsigned: true, transformer: bigintAsNumber })
  balance_after: number;

  /** The reserved credits of the wallet after this row */
  @Column({ type: "bigint", unsigned: true, transformer: bigintAsNumber })
  reserved_after: number;

  /** Why, in a few words ("chat fake/fake-chat", "plan pro", the note of an admin) */
  @Column({ type: "varchar", length: 250 })
  reason: string;

  /** What it comes from: "period:12", "payment:7", "refund:3", "ai_usage:90", "reservation:5"... */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  reference: string | null;

  /** Unique: the same movement is never written twice ("period:12", "payment:7", "consume:5"...) */
  @Column({ type: "varchar", length: 150 })
  idempotency_key: string;

  /** The admin of an adjustment (null for the system) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  created_by: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;
}

/** The credits an AI call holds while it runs (table credit_reservations). */
@Entity("credit_reservations")
@Index("IDX_credit_reservations_status_expires", ["status", "expires_at"])
@Index("IDX_credit_reservations_wallet", ["wallet_id"])
@Index("IDX_credit_reservations_tenant", ["tenant_id"])
@Index("IDX_credit_reservations_wallet_user", ["wallet_id", "user_id", "created_date"])
@Index("IDX_credit_reservations_wallet_created", ["wallet_id", "created_date"])
export class CreditReservation {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "int", unsigned: true })
  wallet_id: number;

  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  @Column({ type: "bigint", unsigned: true, transformer: bigintAsNumber })
  amount: number;

  /** What the call really cost (when it was settled) */
  @Column({ type: "bigint", unsigned: true, default: 0, transformer: bigintAsNumber })
  consumed: number;

  /** active, settled (the call ended), released (it failed) or expired (released by the job) */
  @Column({ type: "varchar", length: 20, default: "active" })
  status: string;

  /** The purpose of the call ("chat", "rag:ask"...) */
  @Column({ type: "varchar", length: 100 })
  purpose: string;

  /** The agent run of the call, when there is one (ai_runs.id) */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  run_id: string | null;

  /** 3.1.5: the person who made the call (the monthly caps of each person); null for the system */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  user_id: string | null;

  /** The client workspace the call is of, when its agency pays it (the wallet is the one of the agency); null = the owner of the wallet */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  used_by_organization_id: string | null;

  /** After this moment the job releases it (a call that never ended: the process stopped) */
  @Column({ type: "datetime" })
  expires_at: Date;

  /**
   * 3.1.14: only the lots of this source pay it ("purchase": a free plan that uses a paid model with the credits it bought,
   * AI.FREE_PLAN_PAID_MODELS "packs"); null = any lot
   */
  @Column({ type: "varchar", length: 20, nullable: true, default: null })
  lot_source: string | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}

/**
 * Credits that came in together (table credit_lots): a period of the plan, a pack bought, a
 * positive adjustment. The consumption takes them in order (the ones that expire first), so the
 * job knows what is left of a period when it ends and a refund knows what is left of its pack.
 */
@Entity("credit_lots")
@Index("IDX_credit_lots_wallet", ["wallet_id", "expires_at"])
@Index("IDX_credit_lots_payment", ["payment_id"])
@Index("IDX_credit_lots_expires", ["expires_at"])
@Index("IDX_credit_lots_tenant", ["tenant_id"])
export class CreditLot {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "int", unsigned: true })
  wallet_id: number;

  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  /** The ledger row that brought them */
  @Column({ type: "int", unsigned: true })
  ledger_id: number;

  /** grant (a period of the plan), purchase (a pack), adjust, rollover (3.1.3: what a period kept for the next one) or overage (3.1.3: used now, paid later) */
  @Column({ type: "varchar", length: 20 })
  source: string;

  /** The payment of a pack (a refund of that payment takes back what is left of it) */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  payment_id: number | null;

  @Column({ type: "bigint", unsigned: true, transformer: bigintAsNumber })
  credits: number;

  @Column({ type: "bigint", unsigned: true, transformer: bigintAsNumber })
  remaining: number;

  /** null = they never expire (adjustments; packs with CREDITS.PACK_EXPIRY_MONTHS 0; the periods with CREDITS.ROLLOVER) */
  @Column({ type: "datetime", nullable: true, default: null })
  expires_at: Date | null;

  /** 3.1.27: when its owner was told that these credits, which it bought, expire soon (once; CREDITS.EXPIRY_NOTICE_DAYS) */
  @Column({ type: "datetime", nullable: true, default: null })
  expiry_notified_at: Date | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
