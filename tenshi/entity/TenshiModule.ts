import { Entity, PrimaryColumn, Column } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * The real state of one module of the application (table tenshi_modules). The desired state is
 * MODULES of tenshi-config.json; this table says what the database has (see
 * tenshi/modules/ModuleStateRepository.ts):
 *   is_installed   its migrations ran (its tables exist)
 *   is_enabled     it was on the last time a process started or reloaded the configuration
 *   has_data       one of its tables has rows (the last time it was checked)
 */
@Entity("tenshi_modules")
export class TenshiModule {
  /** The name of the module ("payments") */
  @PrimaryColumn({ type: "varchar", length: 60 })
  name: string;

  /** The version of the module when it was installed or last started */
  @Column({ type: "varchar", length: 20 })
  version: string;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_installed: boolean;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_enabled: boolean;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  has_data: boolean;

  @Column({ type: "datetime", nullable: true, default: null })
  installed_date: Date | null;

  @Column({ type: "datetime", nullable: true, default: null })
  enabled_date: Date | null;

  @Column({ type: "datetime", nullable: true, default: null })
  disabled_date: Date | null;

  /** When npm run module:purge deleted its data (null = never) */
  @Column({ type: "datetime", nullable: true, default: null })
  data_deleted_date: Date | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
