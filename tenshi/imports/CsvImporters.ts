import { EntityManager, EntityTarget } from "typeorm";

/*
    The CSV importers of the application. Tenshi reads the file and reports; the application says what
    a row is and where it goes:

        registerCsvImporter({
            name: "customers",
            columns: [
                { field: "name",  header: "name",  required: true },
                { field: "email", header: "email", aliases: ["e-mail"], required: true },
                { field: "age",   header: "age",   parse: (text) => toWholeNumber(text) },
            ],
            validate: (row) => (row.email.includes("@") ? [] : ["email is not valid"]),
            entity: Customer,                       // every good row is saved with GenericRepository.add (tenant filled)
            // or: saveBatch: async (rows, manager) => { ... one transaction ... },
        });

    The columns of the file are found by their header (any order, any letter case, extra columns are
    ignored). A row with a problem is reported with its line and why, and never stops the others.
*/

/** One column of the file and the field it fills. */
export interface CsvColumn {
    /** The field of the row it fills ("email") */
    field: string;
    /** The header of the column in the file (letter case ignored) */
    header: string;
    /** Other headers that mean the same */
    aliases?: string[];
    /** An empty value is an error */
    required?: boolean;
    /** Turns the text into the value of the field; throw an Error whose message says what is wrong */
    parse?: (text: string) => unknown;
}

export interface CsvImporter<Row = Record<string, unknown>> {
    /** The name a client sends in POST /imports ("customers") */
    name: string;
    columns: CsvColumn[];
    /** One character; "," by default */
    delimiter?: string;
    /** More checks of a row, for example with the DTO of the application: the messages of what is wrong (none = fine) */
    validate?: (row: Row) => string[] | void | Promise<string[] | void>;
    /** Every good row is saved as a new row of this entity (the organization is filled in multi-tenant mode) */
    entity?: EntityTarget<any>;
    /** Or save a batch yourself: it runs inside one transaction, so the batch goes in whole or not at all */
    saveBatch?: (rows: Row[], manager: EntityManager) => Promise<void>;
}

const importers = new Map<string, CsvImporter<any>>();

/** Registers (or replaces) an importer. Throws when it is badly defined (at start, never in the middle of an import). */
export function registerCsvImporter<Row = Record<string, unknown>>(importer: CsvImporter<Row>): void {
    if (!/^[a-z][a-z0-9_-]{0,99}$/.test(importer?.name ?? "")) {
        throw new Error("An importer name is lowercase letters, digits, \"_\" or \"-\" (at most 100)");
    }
    if (!Array.isArray(importer.columns) || importer.columns.length === 0) {
        throw new Error(`The importer "${importer.name}" needs at least one column`);
    }
    const headers = new Set<string>();
    for (const column of importer.columns) {
        if (!column.field || !column.header) {
            throw new Error(`The importer "${importer.name}": every column needs a field and a header`);
        }
        for (const header of [column.header, ...(column.aliases ?? [])]) {
            const key = header.trim().toLowerCase();
            if (headers.has(key)) {
                throw new Error(`The importer "${importer.name}": the header "${key}" is used by two columns`);
            }
            headers.add(key);
        }
    }
    if (importer.entity === undefined && importer.saveBatch === undefined) {
        throw new Error(`The importer "${importer.name}" needs an entity or a saveBatch`);
    }
    importers.set(importer.name, importer);
}

export function getCsvImporter(name: string): CsvImporter<any> | null {
    return importers.get(name) ?? null;
}

export function csvImporterNames(): string[] {
    return [...importers.keys()].sort();
}

/** Tests only: forget the importers. */
export function clearCsvImporters(): void {
    importers.clear();
}
