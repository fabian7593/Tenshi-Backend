import { moduleRegistry } from "tenshi/modules/ModuleRegistry";
import { hasText, translate } from "tenshi/i18n/Texts";
import { getPermissionService } from "tenshi/rbac/PermissionService";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { DatasetChoice, DatasetDefinition, DatasetField, FieldType, ReportPerson, checkDataset } from "tenshi/reports/DatasetDefinition";

/*
    3.1.25: the datasets of the modules that are on (DatasetDefinition.ts) as one person may ask them now: the ones their
    permissions open, with their labels in their language.
*/

/** A field as a person reads it. */
export interface FieldView {
    name: string;
    label: string;
    type: FieldType;
    choices: DatasetChoice[] | null;
    sensitive: boolean;
    definition: DatasetField;
}

/** A dataset as a person may ask it now. */
export interface DatasetView {
    name: string;
    label: string;
    description: string;
    /** own: only the rows of the person */
    reach: "all" | "own";
    date: string;
    fields: FieldView[];
    definition: DatasetDefinition;
}

const extra = new Map<string, DatasetDefinition>();

/** Opens a dataset that is not of a module (the ones of a module go in `datasets` of defineModule). */
export function registerDataset(definition: DatasetDefinition): void {
    checkDataset(definition);
    extra.set(definition.name, definition);
}

/** Takes one of registerDataset away (tests). */
export function removeDataset(name: string): void {
    extra.delete(name);
}

/** Every dataset of this application: the ones of the modules that are on, and the registered ones. */
export function registeredDatasets(): DatasetDefinition[] {
    return [...moduleRegistry.datasets().filter(dataset => !extra.has(dataset.name)), ...extra.values()];
}

/** How much of [definition] [person] may read: everything of its scope, their own rows, or nothing (null). */
async function reachOf(definition: DatasetDefinition, person: ReportPerson): Promise<"all" | "own" | null> {
    if (definition.when !== undefined && !definition.when()) return null;
    if (definition.scope === "platform") return person.isAdmin && person.organizationId === null ? "all" : null;
    // With companies, the rows of one are asked from inside it: there is no query of a company without a company
    if (definition.scope === "company" && isMultiTenant() && person.organizationId === null) return null;
    if (definition.scope === "person") return "own";
    const permission = typeof definition.permission === "function" ? definition.permission() : definition.permission as string;
    if (person.isAdmin || (await getPermissionService().check(person.role, permission, person.organizationId)).allowed) return "all";
    return definition.own === undefined ? null : "own";
}

async function fieldView(definition: DatasetDefinition, field: DatasetField, person: ReportPerson): Promise<FieldView | null> {
    if (field.permission !== undefined && !person.isAdmin
        && !(await getPermissionService().check(person.role, field.permission, person.organizationId)).allowed) return null;
    const key = `datasets.${definition.name}`;
    const textOf = (name: string, fallback: string) => (hasText("reports", `${key}.${name}`) ? translate(person.language, "reports", `${key}.${name}`) : fallback);
    const choices = field.type !== "choice" ? null
        : typeof field.choices === "function" ? await field.choices(person)
            : (field.choices ?? []).map(choice => ({ value: choice.value, label: textOf(`choices.${field.name}.${choice.value}`, choice.label) }));
    return { name: field.name, label: textOf(`fields.${field.name}`, field.label), type: field.type, choices, sensitive: field.sensitive === true, definition: field };
}

/**
 * What [person] may ask now, in their language. [forModel]: what a model may see and choose, without the sensitive fields
 * (an answer of a model never has one, whatever it asks for).
 */
export async function datasetsFor(person: ReportPerson, forModel: boolean = false): Promise<DatasetView[]> {
    const views: DatasetView[] = [];
    for (const definition of registeredDatasets()) {
        const reach = await reachOf(definition, person);
        if (reach === null) continue;
        const key = `datasets.${definition.name}`;
        const textOf = (name: string, fallback: string) => (hasText("reports", `${key}.${name}`) ? translate(person.language, "reports", `${key}.${name}`) : fallback);
        const fields = (await Promise.all(definition.fields.map(field => fieldView(definition, field, person))))
            .filter((field): field is FieldView => field !== null && !(forModel && field.sensitive));
        views.push({ name: definition.name, label: textOf("label", definition.label), description: textOf("description", definition.description), reach,
                     date: definition.date, fields, definition });
    }
    return views;
}
