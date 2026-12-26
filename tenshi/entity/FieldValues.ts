import { EntityManager, EntityTarget, In } from "typeorm";
import { FieldError, fieldError } from "tenshi/errors/FieldErrors";
import { RuleError } from "tenshi/errors/RuleError";
import { UnitDynamicCentral } from "tenshi/entity/UnitDynamicCentral";

/*
    The values a field of an entity accepts, written once next to its columns:

        export const ORDER_STATUS = ["pending", "paid", "cancelled"] as const;

        export class Order {
          static choices: EntityChoices = {
              status: ORDER_STATUS,                       // the program decides them: they are in the code
              cancel_reason: udcList("CANCEL_REASON"),    // the owner of the SaaS decides them: they are rows of the UDC
          };
        }

    (The third case, each company decides them, is a table of the company and a relation: x-relation.)

    GenericRepository checks every row it adds and every change it makes, so a wrong value never reaches the table whoever sends
    it: a form, the API, an import or a tool of the AI. The contract says them too ("enum", "x-list"), so a web shows a list to
    choose from. The days and the instants are checked here as well: "2026-02-31" is not a day.

    A value the row already had is never refused: an option that was removed from the list later does not stop the rest of the
    form from being saved.
*/

/** The options of a field: a fixed list of the code, or one of the lists of the UDC. */
export type FieldChoices = readonly string[] | { readonly list: string };
export type EntityChoices = Record<string, FieldChoices>;

/** The options are the rows of the list [type] of the UDC (the platform edits them on a screen). */
export const udcList = (type: string): { readonly list: string } => ({ list: type });

/** A value a field does not accept: 400 with data.errors, never a 500. */
export class FieldValueError extends RuleError<"invalid"> {
    constructor(errors: FieldError[]) {
        super("invalid", `Not accepted: ${errors.map(error => error.field).join(", ")}`);
        this.withFields(...errors);
    }
}

/** The choices an entity class declares (its own or the ones it inherits), by property name. */
export function choicesOf(entity: unknown): EntityChoices {
    const choices = typeof entity === "function" ? (entity as { choices?: unknown }).choices : undefined;
    return choices !== null && typeof choices === "object" ? choices as EntityChoices : {};
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whether [text] is a day of the calendar written as YYYY-MM-DD. */
export function isDay(text: string): boolean {
    const match = DAY.exec(text);
    if (match === null) return false;
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** "datetime" and "timestamp", and what they become in PostgreSQL and SQL Server. */
const isInstantType = (type: unknown) => type === Date || ["datetime", "timestamp", "timestamptz", "datetime2"].includes(String(type));

/** The problem of the text of a date column, or null. A Date is always fine: it comes from the code. */
function dateProblem(field: string, type: unknown, value: unknown): FieldError | null {
    if (typeof value !== "string") return null;
    if (type === "date") return isDay(value) ? null : fieldError(field, "format", { format: "YYYY-MM-DD" });
    return Number.isNaN(Date.parse(value)) ? fieldError(field, "format", { format: "date-time" }) : null;
}

/** The codes of [values] that are not an active option of the list [type]. The case counts: a code is stored as it is. */
async function unknownCodes(manager: EntityManager, type: string, values: string[]): Promise<Set<string>> {
    const rows = await manager.find(UnitDynamicCentral, { select: { id: true, code: true }, where: { type, code: In(values), is_deleted: false } });
    const known = new Set(rows.map(row => row.code));
    return new Set(values.filter(value => !known.has(value)));
}

/**
 * Throws FieldValueError when a value of [rows] (new rows, or the changes of one) is not one its field accepts. [before] is
 * the row that changes: what it already had is not checked again.
 */
export async function assertFieldValues(manager: EntityManager, entity: EntityTarget<any>, rows: any[], before: any = null): Promise<void> {
    const metadata = manager.connection.getMetadata(entity);
    const choices = choicesOf(metadata.target);
    const errors: FieldError[] = [];
    for (const column of metadata.columns) {
        const field = column.propertyName;
        const choice = choices[field];
        const isDate = column.type === "date" || isInstantType(column.type);
        if (choice === undefined && !isDate) continue;
        const values = rows.map(row => row?.[field]).filter(value =>
            value !== undefined && value !== null && typeof value !== "function" && value !== before?.[field]);
        if (values.length === 0) continue;
        if (choice === undefined) {
            const problem = values.map(value => dateProblem(field, column.type, value)).find(found => found !== null);
            if (problem) errors.push(problem);
        } else if (values.some(value => typeof value !== "string")) {
            errors.push(fieldError(field, "invalid"));
        } else if ("list" in choice) {
            const unknown = await unknownCodes(manager, choice.list, [...new Set(values as string[])]);
            if (unknown.size > 0) errors.push(fieldError(field, "invalid", { list: choice.list }));
        } else if (values.some(value => !choice.includes(value))) {
            errors.push(fieldError(field, "invalid", { allowed: choice.join(", ") }));
        }
    }
    if (errors.length > 0) throw new FieldValueError(errors);
}
