import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * The billing details of an owner (table billing_details, module billing): what goes on its receipts as the buyer. One row
 * per billing owner (the organization in multi-tenant mode, the user in single mode); every field is optional.
 */
@Entity("billing_details")
@Index("IDX_billing_details_owner", ["owner_id"], { unique: true })
export class BillingDetails {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 100 })
  owner_id: string;

  /** Multi-tenant: the organization; null in single mode */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  organization_id: string | null;

  @Column({ type: "varchar", length: 200, nullable: true, default: null })
  legal_name: string | null;

  @Column({ type: "varchar", length: 60, nullable: true, default: null })
  tax_id: string | null;

  @Column({ type: "varchar", length: 200, nullable: true, default: null })
  address_line1: string | null;

  @Column({ type: "varchar", length: 200, nullable: true, default: null })
  address_line2: string | null;

  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  city: string | null;

  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  state: string | null;

  @Column({ type: "varchar", length: 30, nullable: true, default: null })
  postal_code: string | null;

  /** ISO 3166-1 alpha-2, upper case */
  @Column({ type: "char", length: 2, nullable: true, default: null })
  country: string | null;

  /** Where the receipts are also sent */
  @Column({ type: "varchar", length: 255, nullable: true, default: null })
  email: string | null;

  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  updated_by: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
