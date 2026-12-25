// tenshi/entity/UnitDynamicCentral.ts
import { Entity, PrimaryGeneratedColumn, Column } from "typeorm";
import type { EntityApiDocs } from "tenshi/openapi/EntitySchema";
import type { Translations } from "tenshi/i18n/Translations";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * A row of a simple list of the application (module udc): reasons, categories, regions...
 * Its type says which list it belongs to: one of the types the modules declare (defineModule
 * udcLists or udcTypes) or UDC.TYPES of the configuration (checked when it is created or edited).
 */
@Entity("units_dynamic_central")
export class UnitDynamicCentral {
  /** What the contract (OpenAPI) calls its rows: see EntityApiDocs. */
  static readonly apiDocs: EntityApiDocs = { fields: {}, names: { one: "Value of a list", many: "Values of the lists" } };

  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 100, unique: true })
  code: string;

  /** The original name; the one of who reads in a language without a translation */
  @Column({ type: "varchar", length: 100 })
  name: string;

  /** The name in other languages (tenshi/i18n/Translations.ts); null = only the original */
  @Column({ type: "json", nullable: true })
  translations: Translations | null;

  /** The order in which a form shows the options of a list */
  @Column({ type: "int", default: 0 })
  position: number;

  /** The list of the row ("REFUND_REASON", "CATEGORY"...), or null */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  type: string | null;

  @Column({ type: "varchar", length: 400, nullable: true, default: null })
  description: string | null;

  @Column({ type: "varchar", length: 300, nullable: true, default: null })
  value1: string;

  @Column({ type: "varchar", length: 300, nullable: true, default: null })
  value2: string | null;

  @Column({ type: "varchar", length: 200, nullable: true, default: null })
  father_code: string | null;

  @Column({ type: "varchar", length: 3, nullable: true, default: null })
  country_iso_code: string | null;

  /** Optional extra data as a JSON object (small facts: a color, an order, a translation...) */
  @Column({ type: "json", nullable: true })
  metadata: Record<string, unknown> | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  updated_date: Date | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "varchar", length: 300, nullable: true, default: null })
  user_id: string | null;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  user_updated_id: number | null;

}
