/*
    Entity of a notification template (table notifications): one row per version, a version being a code in one language. Each person
    gets the version of its language (see tenshi/builtin/notification/utils/NotificationVersions.ts).
*/
// tenshi/entity/Notification.ts
import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import type { EntityApiDocs } from "tenshi/openapi/EntitySchema";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";
import { SUPPORTED_LANGUAGES } from "tenshi/i18n/Languages";

@Entity("notifications")
@Index("IDX_notifications_code_language", ["code", "language"], { unique: true })
export class Notification {
  /** What the contract (OpenAPI) says about each field: see EntityApiDocs. The type list is the one of the configuration. */
  static readonly apiDocs: EntityApiDocs = {
    fields: {
      id: { description: "Identifier of the notification.", example: 3, readOnly: true },
      code: { description: "Code that identifies the notification, the same in all its versions (one per language). Other code refers to it, so it cannot change after it was created.", example: "PASSWORD_CHANGED" },
      type: { description: "Category of the notification. One of NOTIFICATIONS.TYPES of the configuration.", example: "SECURITY", enum: () => ConfigManager.getInstance().getConfig().NOTIFICATIONS.TYPES },
      subject: { description: "Subject of the email, or the name of a text of the email messages file.", example: "Your password was changed" },
      email_message: { description: "Body of the email, or the name of a text of the email messages file.", example: "We changed the password of your account." },
      another_message: { description: "Extra text for the front end. The email does not use it.", example: "If it was not you, contact support." },
      notification_message: { description: "Short text the bell of the front end shows.", example: "Your password was changed" },
      required_send_email: { description: "true = sending this notification also sends an email.", example: true },
      text_from_email_message_json: { description: "true = subject and messages are names of the email messages file, not plain texts.", example: false },
      email_template: { description: "Name of the email template to use, or null for a plain text email.", example: "notification" },
      action_url: { description: "Address the user opens when clicking the notification or the button of the email.", example: "https://example.com/account/security" },
      action_text: { description: "Text of the button of the email.", example: "Review my account" },
      language: { description: "Language of the texts of this version, one of the active languages (PREFERENCES.LANGUAGES). Without it, the default language. Each person gets the version of its language, else the one of the default language.", example: "en", enum: [...SUPPORTED_LANGUAGES] },
      is_system: { description: "true = the framework needs it: its texts can be edited but it cannot be deleted.", example: false, readOnly: true },
      customized: { description: "Which text of a system notice goes out in this language: false = the one of Tenshi, true = the one somebody wrote (POST /notification/restore goes back). null = a template: what goes out is always what it says here.", example: false, readOnly: true },
      created_date: { description: "When it was created.", example: "2026-01-15T10:30:00.000Z", readOnly: true },
    },
    editExcludes: ["code"],
    computed: {
      editable: { type: "boolean", description: "false = a system notice of the code of the project that did not declare its variables (declareSystemNotice): its text comes from the code and an edit is refused (400 not_editable)." },
      in_use: { type: "boolean", description: "false = a system notice this SaaS cannot send with what it has on (a module that is off, companies in a SaaS without them, domains, bank transfers): a screen leaves it out. Its text is kept for the day it is turned on." },
      variables: {
        type: "array", description: "The variables the texts of a system notice may have, written {name}; any other one is refused when it is saved. [] in a template.",
        items: {
          type: "object", required: ["name", "example"],
          properties: {
            name: { type: "string", description: "Its name: {name} in the text", example: "plan" },
            example: { type: "string", description: "What a person would read, with sample data, in the language of the version", example: "Pro" },
          },
        },
      },
    },
  };

  @PrimaryGeneratedColumn({ type: "int" })
  id: number;

  //This is the code of the notification, the same in every language: (code, language) is unique.
  @Column({ type: "varchar", length: 60 })
  code: string;

  //This is the type of notificaction, it can be used to categorize notifications.
  //The allowed values come from NOTIFICATIONS.TYPES in the configuration (checked on create and edit), not from the column.
  @Column({ type: "varchar", length: 40, default: "GENERAL" })
  type: string;

  //This is the subject of the notification, you can write the specific subject, or just the name from the emailMessages.json
  @Column({ type: "varchar", length: 100, charset: "utf8mb4", collation: "utf8mb4_unicode_ci" })
  subject: string;

  //This is the message of the notification, you can write the specific message, or just the name from the emailMessages.json
  @Column({ type: "varchar", length: 800, charset: "utf8mb4", collation: "utf8mb4_unicode_ci" })
  email_message: string;

  //This is another message, maybe for show into front end or something like that, this is not used in the email.
  @Column({ type: "varchar", length: 800, charset: "utf8mb4", collation: "utf8mb4_unicode_ci" })
  another_message: string;

  //This is another message, maybe for show into front end or something like that, this is not used in the email.
  @Column({ type: "varchar", length: 800, charset: "utf8mb4", collation: "utf8mb4_unicode_ci" })
  notification_message: string;

  // This is a boolean to indicate if the notification requires to send an email.
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  required_send_email: boolean;

  // This is a boolean to indicate if the notification requires to get the text of the message from the emailMessages.json file.
  //If this is true, the subject, message and another_message will be taken from codes of the emailMessages.json file.
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  text_from_email_message_json: boolean;

  // This is the email template to use, you can write the specific template, if yopu dont have specific tempalte, just send a text
  @Column({ type: "varchar", length: 100, nullable: true })
  email_template: string | null; 

  // This is the URL to redirect the user when he clicks on the notification, or ion the button inside the email
  @Column({ type: "varchar", length: 800, nullable: true, default: null, charset: "utf8mb4", collation: "utf8mb4_unicode_ci" })
  action_url: string | null;

  // This is the text to show in the button inside the email, if you dont have a specific text, just send null
  @Column({ type: "varchar", length: 400, nullable: true, default: null, charset: "utf8mb4", collation: "utf8mb4_unicode_ci" })
  action_text: string | null;

  // This is the language of the texts of this version (a version that says none gets SERVER.DEFAULT_LANGUAGE)
  @Column({ type: "varchar", length: 10, default: "en" })
  language: string;

  // 1 = a notification the framework needs (WELCOME...): it cannot be deleted, its texts can be edited.
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_system: boolean;

  // A notice the framework sends: 0 = with its own text, 1 = with the one of this row (somebody wrote it). null = a template, always the row.
  @Column({ type: "tinyint", nullable: true, transformer: booleanTinyint })
  customized: boolean | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "timestamp", nullable: true, default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date | null;

}
