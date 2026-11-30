import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * One preference of one user (table user_preferences): language, theme, the channels of each kind of
 * notification... Only the values the user changed are stored; the rest come from the defaults of
 * the registry (tenshi/preferences/PreferenceRegistry.ts). The value is JSON.
 */
@Entity("user_preferences")
@Index("IDX_user_preferences_user_key", ["user_id", "pref_key"], { unique: true })
export class UserPreference {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 100 })
  user_id: string;

  @Column({ type: "varchar", length: 100 })
  pref_key: string;

  /** The value as JSON ("\"es\"", "{\"WELCOME\":[\"in_app\"]}") */
  @Column({ type: "text" })
  value: string;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
