import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { bigintAsNumber } from "tenshi/entity/Payment";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/** The states of an import: waiting in the queue, running, done (maybe with bad rows) or failed as a whole. */
export type DataImportStatus = "queued" | "running" | "completed" | "failed";

/**
 * A CSV import (table data_imports): a job of the queue reads the file as a stream and saves
 * it in batches. The row is the progress and the report: how far it is, how many rows went in, and
 * the first rows that were wrong (with their line and why).
 */
@Entity("data_imports")
@Index("IDX_data_imports_owner", ["owner_id", "status"])
@Index("IDX_data_imports_tenant", ["tenant_id"])
export class DataImport {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** The user (single) or the organization (multi) */
  @Column({ type: "varchar", length: 100 })
  owner_id: string;

  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  @Column({ type: "varchar", length: 100 })
  user_id: string;

  /** The name of the importer the application registered ("customers") */
  @Column({ type: "varchar", length: 100 })
  importer: string;

  /** The key of the CSV file in the storage */
  @Column({ type: "varchar", length: 500 })
  source_key: string;

  @Column({ type: "varchar", length: 20, default: "queued" })
  status: DataImportStatus;

  /** Bytes of the file and bytes already read (the progress of a file whose rows are not counted first) */
  @Column({ type: "bigint", unsigned: true, default: 0, transformer: bigintAsNumber })
  total_bytes: number;

  @Column({ type: "bigint", unsigned: true, default: 0, transformer: bigintAsNumber })
  read_bytes: number;

  @Column({ type: "int", unsigned: true, default: 0 })
  processed_rows: number;

  @Column({ type: "int", unsigned: true, default: 0 })
  imported_rows: number;

  @Column({ type: "int", unsigned: true, default: 0 })
  failed_rows: number;

  /** The first wrong rows as JSON text: [{ "line": 5, "errors": ["email is required"] }] */
  @Column({ type: "text", nullable: true, default: null })
  errors: string | null;

  /** Why the whole import failed (a missing column, no file) */
  @Column({ type: "varchar", length: 300, nullable: true, default: null })
  error_message: string | null;

  /** The columns the person matched, as JSON text: { "email": "E-mail address" } (field -> header of the file) */
  @Column({ type: "text", nullable: true, default: null })
  column_map: string | null;

  /** The name of the file, as it was uploaded */
  @Column({ type: "varchar", length: 350, nullable: true, default: null })
  file_name: string | null;

  @Column({ type: "datetime", nullable: true, default: null })
  started_at: Date | null;

  @Column({ type: "datetime", nullable: true, default: null })
  finished_at: Date | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}

