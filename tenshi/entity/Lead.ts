import { Column, Entity, PrimaryGeneratedColumn } from "typeorm";
import type { EntityApiDocs } from "tenshi/openapi/EntitySchema";
import { EntityChoices } from "tenshi/entity/FieldValues";

/** What the person asked for on the landing page: a demo, or a place on the waiting list. */
export const LEAD_KIND = ["demo", "waitlist"] as const;
/** Where the contact is: nobody wrote to them yet, somebody did, they bought, they will not. */
export const LEAD_STATUS = ["new", "contacted", "won", "lost"] as const;

/**
 * Somebody who left their email on the landing page of the SaaS (module leads): not a user, only a contact. It is personal data:
 * deleting one removes the row for good, and the old ones go by themselves (LEADS.KEEP_DAYS).
 */
@Entity("leads")
export class Lead {
    /** What the contract (OpenAPI) calls its rows: see EntityApiDocs. */
    static readonly apiDocs: EntityApiDocs = { fields: {}, names: { one: "Contact of the landing page", many: "Contacts of the landing page" } };

    static readonly choices: EntityChoices = { kind: LEAD_KIND, status: LEAD_STATUS };

    @PrimaryGeneratedColumn({ type: "int", unsigned: true })
    id: number;

    @Column({ type: "varchar", length: 20 })
    kind: typeof LEAD_KIND[number];

    /** In lower case */
    @Column({ type: "varchar", length: 254 })
    email: string;

    @Column({ type: "varchar", length: 120, nullable: true })
    name: string | null;

    @Column({ type: "varchar", length: 120, nullable: true })
    company: string | null;

    @Column({ type: "text", nullable: true })
    message: string | null;

    /** The language of the page they wrote from, to answer in it */
    @Column({ type: "varchar", length: 10, nullable: true })
    language: string | null;

    @Column({ type: "varchar", length: 20, default: "new" })
    status: typeof LEAD_STATUS[number];

    /** What the team writes about the contact: never shown to them */
    @Column({ type: "text", nullable: true })
    notes: string | null;

    @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
    created_date: Date;

    @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
    updated_date: Date;
}
