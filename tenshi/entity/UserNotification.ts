/*
    Entity of a notification sent to a user (table user_notifications).
*/
// tenshi/entity/UserNotification.ts
import { Entity, PrimaryGeneratedColumn, Column, ManyToOne, JoinColumn, Index } from "typeorm";
import { Notification } from "@TenshiJS/entity/Notification";
import { User } from "@TenshiJS/entity/User";
import type { EntityApiDocs } from "tenshi/openapi/EntitySchema";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

@Entity("user_notifications")
@Index("IDX_user_notifications_notification", ["notification"])
export class UserNotification {
  /** What the contract (OpenAPI) says about each field: see EntityApiDocs. */
  static readonly apiDocs: EntityApiDocs = {
    fields: {
      id: { description: "Identifier of the notification of the user.", example: 41, readOnly: true },
      subject: { description: "Subject of the email that was sent.", example: "Your password was changed" },
      email_message: { description: "Body of the email that was sent.", example: "We changed the password of your account." },
      another_message: { description: "Extra text for the front end.", example: "If it was not you, contact support." },
      notification_message: { description: "Short text the bell of the front end shows.", example: "Your password was changed" },
      payload: { description: "Data attached to this notification (any JSON), or null.", example: { order_id: 1234 } },
      is_read: { description: "true = the user already read it.", example: false },
      is_deleted: { description: "true = removed from the list of the user.", example: false, readOnly: true },
      created_date: { description: "When it was sent.", example: "2026-01-15T10:30:00.000Z", readOnly: true },
      notification: { description: "Code of the notification (template) that was sent.", example: "PASSWORD_CHANGED" },
      user_send: { description: "Who sent it, or null when the system did.", example: null },
      user_receive: { description: "Who receives it.", example: "8f14e45f-ceea-467a-9575-1a1b3c7d5e21" },
    },
  };

  @PrimaryGeneratedColumn({ type: "int" })
  id: number;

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

  //the payload for user notification, this is a json object that can contain any data
  @Column({ type: "json", nullable: true })
  payload: any;

  // this identify if the notification is read or not, 0 for not read, 1 for read
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_read: boolean;

  // this identify if the notification is deleted or not, 0 for not deleted, 1 for deleted
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  // The template that was sent, by its code. A code has one row per language, so it is not a foreign key of the database: the
  // relation loads one of the versions, and its code is what counts (the version of the person: NotificationVersions.ts)
  @ManyToOne(() => Notification, notification => notification.id, { createForeignKeyConstraints: false })
  @JoinColumn({ name: "notification", referencedColumnName: "code" })
  notification: Notification;

  //the user that send the notification, this can be null if the notification is sent by the system
  @ManyToOne(() => User, user => user.id)
  @JoinColumn({ name: "user_send", referencedColumnName: "id" })
  user_send: User | null;

  //the user that receive the notification, this is required
  @ManyToOne(() => User, user => user.id)
  @JoinColumn({ name: "user_receive", referencedColumnName: "id" })
  user_receive: User;
}
