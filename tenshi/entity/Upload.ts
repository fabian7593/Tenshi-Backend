import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { bigintAsNumber } from "tenshi/entity/Payment";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/** The states of an upload (the column status). */
export type UploadStatus = "active" | "paused" | "complete" | "expired" | "canceled";

/**
 * A large file sent in parts with the tus protocol (table uploads). The bytes live in the
 * storage (FILE_STORAGE) under [storage_key]; this row is what the user sees: the progress, the
 * state and the checksum. The owner is the user, or the organization in multi-tenant mode.
 */
@Entity("uploads")
@Index("IDX_uploads_owner", ["owner_id", "status"])
@Index("IDX_uploads_status_expiry", ["status", "expires_at"])
@Index("IDX_uploads_tenant", ["tenant_id"])
@Index("IDX_uploads_upload_id", ["upload_id"], { unique: true })
export class Upload {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** The id tus gives the upload (the last part of its address); unique */
  @Column({ type: "varchar", length: 64 })
  upload_id: string;

  /** The key of the file in the storage ("uploads/<id>") */
  @Column({ type: "varchar", length: 200 })
  storage_key: string;

  /** The user (single) or the organization (multi) that owns it */
  @Column({ type: "varchar", length: 100 })
  owner_id: string;

  /** The organization (multi-tenant), null in single mode */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  /** The user that sends it */
  @Column({ type: "varchar", length: 100 })
  user_id: string;

  @Column({ type: "varchar", length: 350 })
  file_name: string;

  @Column({ type: "varchar", length: 150, nullable: true, default: null })
  content_type: string | null;

  /** Total bytes */
  @Column({ type: "bigint", unsigned: true, transformer: bigintAsNumber })
  size: number;

  @Column({ type: "bigint", unsigned: true, default: 0, transformer: bigintAsNumber })
  bytes_received: number;

  @Column({ type: "varchar", length: 20, default: "active" })
  status: UploadStatus;

  /** The checksum of the whole file the client announced (algorithm + hex), or the one computed at the end */
  @Column({ type: "varchar", length: 140, nullable: true, default: null })
  checksum: string | null;

  /** Where the finished file went: "document" (default) or the name of a target an application registered */
  @Column({ type: "varchar", length: 50, default: "document" })
  target: string;

  /** The id of the row the target made (the document) */
  @Column({ type: "varchar", length: 64, nullable: true, default: null })
  target_id: string | null;

  /** Why it ended badly (a wrong checksum, a limit) */
  @Column({ type: "varchar", length: 300, nullable: true, default: null })
  error_message: string | null;

  /** What the client sent when it created the upload (name, type, target data), as JSON text */
  @Column({ type: "text", nullable: true, default: null })
  metadata: string | null;

  /** After this moment an unfinished upload is cleaned up */
  @Column({ type: "datetime" })
  expires_at: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  completed_at: Date | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
