import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * A slug a company gave up (table organization_retired_slugs, 2.1l.1): for BRANDING_SLUG_WAIT_DAYS after it was retired no OTHER
 * company may take it, so an old sign-in address never lands on somebody else's page. The company that gave it up may take it back.
 */
@Entity("organization_retired_slugs")
@Index("IDX_retired_slugs_slug", ["slug", "retired_at"])
export class OrganizationRetiredSlug {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 40 })
  slug: string;

  /** The company that had it */
  @Column({ type: "varchar", length: 36 })
  organization_id: string;

  @Column({ type: "datetime" })
  retired_at: Date;
}
