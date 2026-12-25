import { DataSource, EntityManager } from "typeorm";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { UnitDynamicCentral } from "@TenshiJS/entity/UnitDynamicCentral";
import { choicesOf } from "@TenshiJS/entity/FieldValues";
import { RuleError } from "@TenshiJS/errors/RuleError";
import { fieldError } from "@TenshiJS/errors/FieldErrors";
import type { Language } from "@TenshiJS/i18n/Languages";
import { storedTranslations, textIn } from "@TenshiJS/i18n/Translations";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import type { UdcListDeclaration } from "@TenshiJS/modules/UdcListDefinition";
import { readableCode } from "@TenshiJS/billing/PlanOptions";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { allowedUdcTypes } from "@TenshiJS/builtin/udc/validations/UdcValidations";
import UdcRepository, { freeCode } from "@TenshiJS/builtin/udc/repositories/UdcRepository";

/*
    The lists of options as people see them (the rows are the table units_dynamic_central):

      lists      every list with its name, how many options it has and whether a form uses it: the screen of the platform
      options    the options of ONE list, for the form that has it: anybody with a session, only the lists that a field uses
                 (static choices of an entity), only the code and the name
      order      the order in which people see the options
      seedLists  the options a module starts with, once

    An option that was removed keeps its row (is_deleted): the rows that have it still show its name.
*/

export class UdcRuleError extends RuleError<"not_found" | "invalid"> {}

export interface UdcListView {
    type: string;
    name: string;
    description: string | null;
    /** How many options it has now */
    items: number;
    /** false: no field of the application uses it */
    used: boolean;
}

export interface UdcOptionView {
    code: string;
    name: string;
    /** false: it was removed. A form does not offer it, but a row that has it shows its name */
    is_active: boolean;
}

/** The lists that the modules that are on declare, by type. Two modules can use the same list: the one that gives it a name counts. */
function declaredLists(): Map<string, UdcListDeclaration> {
    const lists = new Map<string, UdcListDeclaration>();
    for (const list of moduleRegistry.udcLists()) {
        if (lists.get(list.type)?.texts === undefined) lists.set(list.type, list);
    }
    return lists;
}

/** The lists that a field of an entity uses. */
async function usedLists(): Promise<Set<string>> {
    const dataSource = await Database.getInstance();
    const choices = dataSource.entityMetadatas.flatMap(metadata => Object.values(choicesOf(metadata.target)));
    return new Set(choices.flatMap(choice => "list" in choice ? [choice.list] : []));
}

/** What people call the list: what its module says, else its type in words ("PET_KIND" is "Pet kind"). */
function nameOfList(type: string, declared: UdcListDeclaration | undefined, language: Language): { name: string; description: string | null } {
    const texts = declared?.texts?.[language] ?? declared?.texts?.[ConfigManager.getInstance().getConfig().SERVER?.DEFAULT_LANGUAGE as Language] ?? declared?.texts?.en;
    return texts ? { name: texts.name, description: texts.description ?? null } : { name: readableCode(type.toLowerCase()), description: null };
}

const byPosition = (a: UnitDynamicCentral, b: UnitDynamicCentral) => a.position - b.position || a.id - b.id;

export class UdcListService {
    constructor(private readonly units: UdcRepository = new UdcRepository()) {}

    /** Every list there can be, the ones a form uses first. */
    async lists(language: Language): Promise<UdcListView[]> {
        const [used, rows, declared] = [await usedLists(), await this.units.itemsByType(), declaredLists()];
        return allowedUdcTypes()
            .map(type => ({ type, ...nameOfList(type, declared.get(type), language), items: rows.get(type) ?? 0, used: used.has(type) }))
            .sort((a, b) => Number(b.used) - Number(a.used) || a.name.localeCompare(b.name, language));
    }

    /** The options of [type] in [language], in their order. A list that no field uses is not found: it may be internal. */
    async options(type: string, language: Language): Promise<UdcOptionView[]> {
        if (!(await usedLists()).has(type)) throw new UdcRuleError("not_found", "No field uses a list with this type");
        const rows: UnitDynamicCentral[] = await this.units.findAll(false, { where: { type } }) ?? [];
        return [...rows].sort(byPosition).map(row => ({ code: row.code, name: textIn(row, language).name, is_active: !row.is_deleted }));
    }

    /** The options of [type] in the order of [ids]; the ones that are not named go after them, in the order they had. */
    async order(type: string, ids: number[]): Promise<void> {
        await withTransaction(async manager => {
            const units = this.units.withManager(manager);
            const rows: UnitDynamicCentral[] = [...(await units.findAll(true, { where: { type } }) ?? [])].sort(byPosition);
            if (ids.some(id => !rows.some(row => row.id === id)) || new Set(ids).size !== ids.length) {
                throw new UdcRuleError("invalid", "ids must be options of the list, each one once").withFields(fieldError("ids", "invalid"));
            }
            const next = [...ids, ...rows.map(row => row.id).filter(id => !ids.includes(id))];
            for (const row of rows) {
                const position = next.indexOf(row.id) + 1;
                if (row.position !== position) await units.update(row.id, { position }, true);
            }
        });
    }
}

/**
 * Writes the options the modules start with. Only in a list that never had a row (a removed option keeps its row, so it never
 * comes back), and a second process that starts at the same time changes nothing.
 */
export async function seedLists(dataSource: DataSource): Promise<void> {
    for (const list of moduleRegistry.udcLists()) {
        if ((list.items ?? []).length > 0) await dataSource.transaction(manager => seedList(manager, list));
    }
}

async function seedList(manager: EntityManager, list: UdcListDeclaration): Promise<void> {
    if (await manager.count(UnitDynamicCentral, { where: { type: list.type } }) > 0) return;
    const codes = new Set<string>();
    const rows = (list.items ?? []).map((item, index) => {
        const code = item.code ?? freeCode(list.type, item.name, codes);
        codes.add(code);
        return { code, name: item.name, type: list.type, translations: storedTranslations(item.translations ?? {}), position: index + 1 };
    });
    await manager.createQueryBuilder().insert().orIgnore().into(UnitDynamicCentral).values(rows as any).execute();
}
