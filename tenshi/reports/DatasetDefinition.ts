import type { EntityTarget, ObjectLiteral } from "typeorm";
import type { Language } from "tenshi/i18n/Languages";

/*
    3.1.25: the catalog of the reports, a semantic layer: what may be asked about the data, and by whom. Nothing is open
    unless a module declares it (datasets of defineModule):

        datasets: [{
            name: "orders", entity: Order, scope: "company", permission: "order.get_all",
            label: "Orders", description: "One row per order of the shop", date: "created",
            where: [{ column: "is_deleted", is: 0 }],
            relations: [{ name: "seller", entity: User, on: "seller_id" }],
            fields: [
                { name: "created", label: "Date", type: "date", column: "created_date" },
                { name: "state", label: "State", type: "choice", column: "status", choices: [{ value: "paid", label: "Paid" }] },
                { name: "total", label: "Total", type: "money", column: "total", currency: "currency" },
                { name: "seller", label: "Seller", type: "text", of: "seller", columns: ["first_name", "last_name"], identity: true },
                { name: "email", label: "Email", type: "text", column: "customer_email", sensitive: true },
            ],
        }],

    A person, or a model, only chooses names of this list: the tables and the columns come from here, never from them
    (ReportRunner.ts). Who may read a dataset is decided by the permission of the module that owns it, and the company
    of the request is always in the query.

    Its texts in each language are in the area "reports": datasets.<name>.label, .description, .fields.<field> and
    .choices.<field>.<value>; the English ones written here are the fallback.
*/

/** Who asks the data. */
export interface ReportPerson {
    userId: string;
    role: string | null;
    isAdmin: boolean;
    /** The company of the request (null: outside a company, or single mode) */
    organizationId: string | null;
    language: Language;
}

export interface DatasetChoice {
    value: string;
    label: string;
}

export type FieldType = "text" | "choice" | "number" | "money" | "date" | "boolean";

export interface DatasetField {
    /** Lowercase letters, digits and "_" (its name in a query) */
    name: string;
    label: string;
    type: FieldType;
    /** The column of the table (or of the relation [of]) */
    column?: string;
    /** A text made of several columns, joined with a space ("first_name", "last_name") */
    columns?: string[];
    /** The relation the column is in; without it, the table of the dataset */
    of?: string;
    /** It names the row of its relation (a person, a company): two with the same name are counted apart */
    identity?: boolean;
    /** Only what is before this sign ("chat:summary" with ":" is "chat"): several codes that are one thing for a person */
    until?: string;
    /** A number is divided by this (milliseconds by 1000 are seconds) */
    divide?: number;
    /** type choice: what each code is. A function when it depends on the person (the roles of the company) */
    choices?: DatasetChoice[] | ((person: ReportPerson) => Promise<DatasetChoice[]>);
    /** type money: the column with the currency; the amount is in minor units (cents) */
    currency?: string;
    /** Never offered nor sent to a model (an email, an address); a person may add it by hand */
    sensitive?: boolean;
    /** Another permission, besides the one of the dataset */
    permission?: string;
}

/** A relation to ONE row of another table. To many rows it would count each one several times: it is not offered. */
export interface DatasetRelation {
    name: string;
    entity: EntityTarget<ObjectLiteral>;
    /** The column of the dataset with the key of the other table */
    on: string;
    /** The key of the other table ("id" by default) */
    key?: string;
}

/**
 * company: the rows of the company of the request (in single mode, all of them); person: the rows of who asks;
 * platform: every row, only for the super admin outside a company.
 */
export type DatasetScope = "company" | "person" | "platform";

export interface DatasetDefinition {
    /** Lowercase letters, digits and "_" */
    name: string;
    entity: EntityTarget<ObjectLiteral>;
    scope: DatasetScope;
    /** The permission to read it: a function when it depends on the mode (a platform one needs the super admin, and no permission) */
    permission?: string | (() => string);
    /** Who does not have the permission reads their own rows, by this column */
    own?: { column: string };
    /** The column of the company ("organization_id" by default) */
    organizationColumn?: string;
    label: string;
    /** One line for the person, and for the model that chooses it */
    description: string;
    /** The name of its main date: the one the periods use */
    date: string;
    fields: DatasetField[];
    relations?: DatasetRelation[];
    /** What its rows always fulfil ({ column: "is_deleted", is: 0 }) */
    where?: Array<{ column: string; is: string | number }>;
    /** Whether it makes sense in this application (the members only exist with companies) */
    when?: () => boolean;
}

const NAME = /^[a-z][a-z0-9_]{0,39}$/;

function checkFields(definition: DatasetDefinition): void {
    const where = `The dataset "${definition.name}"`;
    const names = new Set<string>();
    const relations = new Set((definition.relations ?? []).map(relation => relation.name));
    for (const field of definition.fields) {
        if (!NAME.test(field.name) || names.has(field.name)) throw new Error(`${where}: "${field.name}" is not a new name of lowercase letters, digits and "_"`);
        names.add(field.name);
        if ((field.column === undefined) === (field.columns === undefined)) throw new Error(`${where}: the field "${field.name}" needs a column (or columns)`);
        if (field.of !== undefined && !relations.has(field.of)) throw new Error(`${where}: the field "${field.name}" is of a relation that is not there ("${field.of}")`);
        if (field.type === "money" && (field.currency === undefined || field.of !== undefined)) throw new Error(`${where}: the amount "${field.name}" needs the column of its currency, in its own table`);
        if (field.until !== undefined && !/^[:./_-]$/.test(field.until)) throw new Error(`${where}: "until" of the field "${field.name}" is one sign (: . / _ -)`);
        if (field.divide !== undefined && (field.type !== "number" || !(field.divide > 0))) throw new Error(`${where}: "divide" of the field "${field.name}" is for a number, and more than 0`);
        if (field.type === "choice" && field.choices === undefined) throw new Error(`${where}: the field "${field.name}" needs its choices`);
    }
    const date = definition.fields.find(field => field.name === definition.date);
    if (date?.type !== "date" || date.of !== undefined) throw new Error(`${where}: "date" must be one of its own fields of type date`);
}

/** Refuses a dataset that could not work, or that nobody said who may read. */
export function checkDataset(definition: DatasetDefinition): void {
    if (!NAME.test(definition.name)) throw new Error(`A dataset needs a name of lowercase letters, digits and "_": "${definition.name}"`);
    if (definition.scope === "platform" ? definition.permission !== undefined : definition.scope === "company" && definition.permission === undefined) {
        throw new Error(`The dataset "${definition.name}": one of the company needs the permission that reads it; one of the platform is only for the super admin`);
    }
    if (definition.scope === "person" && definition.own === undefined) throw new Error(`The dataset "${definition.name}": one of the person needs "own"`);
    checkFields(definition);
}
