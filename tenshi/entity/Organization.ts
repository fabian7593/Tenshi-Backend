import { Entity, PrimaryColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * The state of an organization: suspended = the platform stopped it (nobody of it can enter, its sessions ended, its billing is
 * paused) until it is reactivated; closed = nobody can enter it any more (its data stays).
 */
export type OrganizationStatus = "active" | "suspended" | "closed";

/** The state of the custom domain of a company (2.1q). */
export type CustomDomainStatus = "pending" | "verified" | "failed";

/**
 * An organization (multi-tenant,; table organizations): the tenant whose rows the tenant
 * entities keep apart. Its members are in organization_members; closing it ends their sessions in
 * it and keeps every row (nothing is deleted).
 */
@Entity("organizations")
@Index("IDX_organizations_status", ["status"])
@Index("IDX_organizations_closing_at", ["status", "closing_at"])
@Index("UQ_organizations_slug", ["slug"], { unique: true })
@Index("IDX_organizations_logo", ["logo_storage_key"])
@Index("IDX_organizations_parent", ["parent_id"])
@Index("UQ_organizations_custom_domain", ["custom_domain"], { unique: true })
@Index("IDX_organizations_domain_check", ["custom_domain_status", "custom_domain_checked_at"])
export class Organization {
  /** A random UUID (the claim "org" of the tokens) */
  @PrimaryColumn({ type: "varchar", length: 36 })
  id: string;

  @Column({ type: "varchar", length: 150 })
  name: string;

  @Column({ type: "enum", enum: ["active", "suspended", "closed"], default: "active" })
  status: OrganizationStatus;

  /** Who created it (its first owner) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  created_by: string | null;

  @Column({ type: "datetime", nullable: true, default: null })
  closed_date: Date | null;

  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  closed_by: string | null;

  /** The platform console: when the company was suspended (null: it is not); the audit keeps the history */
  @Column({ type: "datetime", nullable: true, default: null })
  suspended_at: Date | null;

  /** The platform console: why it was suspended (the owner of the company can read it) */
  @Column({ type: "varchar", length: 500, nullable: true, default: null })
  suspended_reason: string | null;

  /** The platform console: the super admin that suspended it */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  suspended_by: string | null;

  /** B7: the day the closing is scheduled for (the end of the paid period); null = no closing scheduled. A job closes it. */
  @Column({ type: "datetime", nullable: true, default: null })
  closing_at: Date | null;

  /** B7: who asked for the scheduled closing */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  closing_requested_by: string | null;

  /** B7: the subscription whose cancel at the end of the period the closing set (so undoing it can resume it); null = none */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  closing_subscription_id: number | null;

  /**
   * 2.1l.1, branding (TENANCY.ORG_BRANDING): what the company shows. It is always kept; whether it is applied depends on the
   * switch and the plan (a lower plan stops applying it and never erases it).
   * The slug is the address of its sign-in page (white_label); unique; made for every company, a retired one waits
   * (table organization_retired_slugs) before another company may take it.
   */
  @Column({ type: "varchar", length: 40, nullable: true, default: null })
  slug: string | null;

  /** The name the company shows when it differs from its name; null: the name */
  @Column({ type: "varchar", length: 150, nullable: true, default: null })
  display_name: string | null;

  /** The accent color as "#rrggbb" (it passed the contrast check when it was saved); null: the one of the SaaS */
  @Column({ type: "varchar", length: 7, nullable: true, default: null })
  accent_color: string | null;

  /** white_label: hide the "powered by" of the SaaS */
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  hide_powered_by: boolean;

  /**
   * The logo: the key of the file in the storage ("organization-logos/<24 hex>.<ext>": a copy made from a finished upload; the
   * random part is the public address of the logo, so it never shows the id of the company), its type and size; null: no logo
   */
  @Column({ type: "varchar", length: 200, nullable: true, default: null })
  logo_storage_key: string | null;

  @Column({ type: "varchar", length: 50, nullable: true, default: null })
  logo_content_type: string | null;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  logo_width: number | null;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  logo_height: number | null;

  /**
   * 2.1q, the custom domain (TENANCY.CUSTOM_DOMAINS, white label): "app.acme.com" in lower case and Punycode, unique; null: none. Like the
   * rest of the brand it is kept when the plan or the switch stop applying it.
   */
  @Column({ type: "varchar", length: 253, nullable: true, default: null })
  custom_domain: string | null;

  /** pending = its TXT record was not found yet; verified = proved (it works); failed = it was proved and the record has been missing for 3 days */
  @Column({ type: "varchar", length: 10, nullable: true, default: null })
  custom_domain_status: CustomDomainStatus | null;

  /** The value of the TXT record that proves the domain: one per company, kept when the domain changes */
  @Column({ type: "varchar", length: 64, nullable: true, default: null })
  custom_domain_token: string | null;

  /** When the domain was proved (the last time it went to verified) */
  @Column({ type: "datetime", nullable: true, default: null })
  custom_domain_verified_at: Date | null;

  /** The last check that counted */
  @Column({ type: "datetime", nullable: true, default: null })
  custom_domain_checked_at: Date | null;

  /** How many daily checks in a row did not find the TXT record */
  @Column({ type: "int", unsigned: true, default: 0 })
  custom_domain_failures: number;

  /**
   * 2.1l.2, the agency shape (TENANCY.SUB_ACCOUNTS): the agency this company is a client workspace of; null = a normal company or an
   * agency. One level only: a workspace never has children and an agency is never a child. Kept (never erased) while the switch is off.
   */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  parent_id: string | null;

  /**
   * 2.1l.2: when the agency handed this workspace over to its client (the client owns it now); null = the agency owns it. A transferred
   * workspace is no longer covered by the subscription of the agency and does not take the brand of the agency.
   */
  @Column({ type: "datetime", nullable: true, default: null })
  transferred_at: Date | null;

  /**
   * 2.1l.2: after a transfer, the role the agency team keeps in the workspace, chosen (and removable) by the client; null = the agency
   * team has no access. Only used while parent_id is set and transferred_at is not null.
   */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  collaborator_role: string | null;

  /**
   * 2.1l.2: who pays for this client workspace, fixed when the agency made it from TENANCY.SUB_ACCOUNT_BILLING ("parent": the subscription of
   * the agency covers it; "each": it pays for itself). Changing the switch later only applies to the workspaces made after. null: not a workspace.
   */
  @Column({ type: "varchar", length: 10, nullable: true, default: null })
  billing_mode: string | null;

  /**
   * 2.1p: a client workspace PAUSED: nobody enters it (the agency team nor the client), it does not count against client_workspaces and
   * its data stays. null = not paused. Only a client workspace of an agency is ever paused.
   */
  @Column({ type: "datetime", nullable: true, default: null })
  paused_at: Date | null;

  /** 2.1p: why it is paused: "plan_limit" (the plan shrank: it comes back by itself when the plan grows) or "manual" (only a person resumes it) */
  @Column({ type: "varchar", length: 30, nullable: true, default: null })
  paused_reason: string | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
