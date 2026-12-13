import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { bigintAsNumber } from "tenshi/entity/Payment";

/** 3.1.5: what a cap limits: the whole wallet, each person of a role, or one person. */
export type CreditCapScope = "wallet" | "role" | "user";

/**
 * 3.1.5: a monthly cap of the AI credits of one wallet (table credit_caps), set by its owner.
 *   wallet   every credit the wallet uses in a calendar month (subject "")
 *   role     what each person of the role [subject] uses in a month (organizations; 0 = the role has no AI)
 *   user     the cap of one person [subject] (a user id): an exception that wins over the cap of its role
 * The reservations decide (tenshi/credits/CreditCaps.ts): a call that would pass a cap is refused before anything is held.
 */
@Entity("credit_caps")
@Index("IDX_credit_caps_subject", ["wallet_id", "scope", "subject"], { unique: true })
@Index("IDX_credit_caps_tenant", ["tenant_id"])
export class CreditCap {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "int", unsigned: true })
  wallet_id: number;

  /** The organization of the wallet (multi-tenant), or null */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  @Column({ type: "varchar", length: 10 })
  scope: CreditCapScope;

  /** "" for the wallet, the code of the role, or the id of the person */
  @Column({ type: "varchar", length: 100, default: "" })
  subject: string;

  /** The credits a calendar month (0 = no AI) */
  @Column({ type: "bigint", unsigned: true, transformer: bigintAsNumber })
  monthly_credits: number;

  /** Who set it last */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  created_by: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
