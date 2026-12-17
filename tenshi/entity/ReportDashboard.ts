import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * 3.1.25: a dashboard a person made (table report_dashboards): a title and its charts. One of the company (scope "space": its
 * people see it, or only some roles) or one of a person (scope "person"). It keeps what each chart asks, never the data: it is
 * asked again each time, with the permissions of who looks. The ones of the SaaS are in its code (tenshi/reports/Dashboards.ts).
 */
@Entity("report_dashboards")
@Index("IDX_report_dashboards_space_scope", ["space", "scope", "user_id"])
export class ReportDashboard {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** Where it is used: "org:<id>" (a company, an agency or a client workspace), or "platform" in single mode */
  @Column({ type: "varchar", length: 120 })
  space: string;

  /** "space" or "person" */
  @Column({ type: "varchar", length: 10 })
  scope: string;

  /** Whose it is (scope "person"); null for one of the company */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  user_id: string | null;

  @Column({ type: "varchar", length: 80 })
  title: string;

  @Column({ type: "varchar", length: 160, default: "" })
  description: string;

  /** Its charts, in order: [{ id, title, query, size }] (JSON) */
  @Column({ type: "mediumtext" })
  widgets: string;

  /** The codes of the roles that see it (JSON); null: everybody in the company */
  @Column({ type: "text", nullable: true, default: null })
  roles: string | null;

  /** An agency only: the client workspaces it still owns use it too, each one with its own data */
  @Column({ type: "tinyint", width: 1, default: 0 })
  shared_with_clients: boolean;

  /** Who wrote it last (null once that person is erased) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  updated_by: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
