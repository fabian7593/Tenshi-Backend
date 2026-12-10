import { isDeepStrictEqual } from "util";
import { EntityManager } from "typeorm";
import { CreditPack } from "@TenshiJS/entity/CreditPack";
import { CreditActionPrice } from "@TenshiJS/entity/CreditActionPrice";
import { isDeclaredCreditAction } from "@TenshiJS/credits/CreditActions";
import { formatAmount } from "@TenshiJS/payments/Money";
import { parseTranslations, storedTranslations, translationsAfter } from "@TenshiJS/i18n/Translations";
import { PlanFilePart, PlanFileReview, changedFields, checkKeys, checked, emptyReview, fieldsText, itemsOf, withoutOffLanguages } from "@TenshiJS/billing/PlanFile";
import { CreditPackAdminService } from "@TenshiJS/builtin/credits/services/CreditPackAdminService";
import { CreditActionPriceAdminService } from "@TenshiJS/builtin/credits/services/CreditActionPriceAdminService";
import { ActionPriceInput, PackInput, parseActionPriceBody, parsePackBody } from "@TenshiJS/builtin/credits/validations/CreditValidations";

/*
    The packs of credits and the price in credits of each action, in plans.json (tenshi/billing/PlanFile.ts says how the file is read).

      credit_packs     the whole list on sale. A pack has no code: it is known by what it sells (credits, price and currency), which never
                       changes, so another price is another pack. One that is not in the list is turned off, not deleted
      credit_actions   by code. The code of the application declares them (declareCreditAction) and the start writes their rows: the file
                       only sets their price, their texts and whether they charge. An action that is not in the file stays as it is
*/

const PACK_KEYS = ["name", "translations", "credits", "price", "currency", "is_active", "sort_order"];
const ACTION_KEYS = ["code", "credits", "name", "description", "translations", "is_active"];

/** "500 credits for 10.00 USD". */
const packText = (pack: { credits?: number; price?: number; currency?: string }): string => `${pack.credits} credits for ${formatAmount(Number(pack.price), String(pack.currency))}`;

/** What [change] leaves in the translations of a row, when it is not what it has. */
const translationsChangeOf = (now: unknown, change: PackInput["translations"]): boolean =>
    change !== undefined && !isDeepStrictEqual(translationsAfter(now, change), storedTranslations(parseTranslations(now)));

/** The sections credit_packs and credit_actions of the file. */
export class CreditFileService implements PlanFilePart {
    readonly sections = ["credit_packs", "credit_actions"];

    constructor(private readonly packs: CreditPackAdminService = new CreditPackAdminService(),
                private readonly actions: CreditActionPriceAdminService = new CreditActionPriceAdminService()) {}

    /** The packs and the prices of the actions, as the file writes them. */
    async export(manager: EntityManager): Promise<Record<string, unknown>> {
        const withTranslations = (row: { translations: unknown }) => {
            const translations = storedTranslations(parseTranslations(row.translations));
            return translations === null ? {} : { translations };
        };
        return {
            credit_packs: (await this.storedPacks(manager)).map(pack => ({
                name: pack.name, ...withTranslations(pack), credits: pack.credits, price: pack.price, currency: pack.currency, is_active: pack.is_active, sort_order: pack.sort_order,
            })),
            credit_actions: (await this.storedActions(manager)).map(action => ({
                code: action.code, credits: action.credits, name: action.name, description: action.description, ...withTranslations(action), is_active: action.is_active,
            })),
        };
    }

    /** What the two sections change. */
    async review(file: Record<string, unknown>, manager: EntityManager): Promise<PlanFileReview> {
        const review = emptyReview();
        const packs = itemsOf(file, "credit_packs", review);
        if (packs !== null) this.reviewPacks(packs, await this.storedPacks(manager), review);
        const actions = itemsOf(file, "credit_actions", review);
        if (actions !== null) this.reviewActions(actions, await this.storedActions(manager), review);
        return review;
    }

    private storedPacks(manager: EntityManager): Promise<CreditPack[]> {
        return manager.find(CreditPack, { where: { is_deleted: false }, order: { sort_order: "ASC", id: "ASC" } });
    }

    private storedActions(manager: EntityManager): Promise<CreditActionPrice[]> {
        return manager.find(CreditActionPrice, { order: { code: "ASC" } });
    }

    private reviewPacks(items: Array<Record<string, unknown>>, stored: CreditPack[], review: PlanFileReview): void {
        const left = [...stored];
        items.forEach((item, index) => {
            const where = `credit_packs[${index}]`;
            checkKeys(item, PACK_KEYS, where, review);
            const input = checked(where, review, () => parsePackBody(withoutOffLanguages(item, where, review), true));
            if (input === null) return;
            const same = left.filter(pack => pack.credits === input.credits && pack.price === input.price && pack.currency === input.currency);
            const now = same.find(pack => pack.name === input.name) ?? same.find(pack => pack.is_active) ?? same[0];
            if (now === undefined) {
                const pack = { sort_order: index, ...input };
                review.changes.push({ sign: "+", text: `pack "${input.name}": ${packText(pack)}${input.is_active === false ? " (off)" : ""}`, run: async run => { await this.packs.create(pack, run.context); } });
                return;
            }
            left.splice(left.indexOf(now), 1);
            this.reviewPack(now, input, review);
        });
        left.filter(pack => pack.is_active).forEach(pack => review.changes.push({
            sign: "-", text: `pack "${pack.name}": ${packText(pack)}: off, not sold any more (the credits people bought stay)`,
            run: run => this.packs.update(pack.id, { is_active: false }, run.context),
        }));
    }

    private reviewPack(now: CreditPack, input: PackInput, review: PlanFileReview): void {
        const { credits: _credits, price: _price, currency: _currency, translations, ...fields } = input;
        const changes: PackInput = changedFields(now as unknown as Record<string, unknown>, fields);
        if (translationsChangeOf(now.translations, translations)) changes.translations = translations;
        if (Object.keys(changes).length === 0) review.unchanged++;
        else review.changes.push({ sign: "~", text: `pack "${now.name}": ${fieldsText({ ...now, translations: parseTranslations(now.translations) }, { ...changes })}`, run: run => this.packs.update(now.id, changes, run.context) });
    }

    private reviewActions(items: Array<Record<string, unknown>>, stored: CreditActionPrice[], review: PlanFileReview): void {
        const seen = new Set<string>();
        items.forEach((item, index) => {
            const code = typeof item.code === "string" ? item.code.trim() : "";
            const where = `credit_actions[${index}]${code !== "" ? ` (${code})` : ""}`;
            checkKeys(item, ACTION_KEYS, where, review);
            if (seen.has(code)) review.problems.push(`credit_actions: "${code}" is twice in the file`);
            seen.add(code);
            const now = stored.find(action => action.code === code);
            if (now === undefined) {
                review.problems.push(`${where}: ${isDeclaredCreditAction(code)
                    ? "the code declares it and the database does not have it yet: run npm run setup"
                    : `no code charges that action. Declare it with declareCreditAction and charge it with spendCredits(code)${stored.length > 0 ? ` (there are: ${stored.map(action => action.code).join(", ")})` : ""}`}`);
                return;
            }
            const { code: _code, ...body } = withoutOffLanguages(item, where, review);
            const input = checked(where, review, () => parseActionPriceBody(body));
            if (input !== null) this.reviewAction(now, input, review);
        });
    }

    private reviewAction(now: CreditActionPrice, input: ActionPriceInput, review: PlanFileReview): void {
        const { translations, ...fields } = input;
        const changes: ActionPriceInput = changedFields(now as unknown as Record<string, unknown>, fields);
        if (translationsChangeOf(now.translations, translations)) changes.translations = translations;
        if (Object.keys(changes).length === 0) review.unchanged++;
        else review.changes.push({ sign: "~", text: `action ${now.code}: ${fieldsText({ ...now, translations: parseTranslations(now.translations) }, { ...changes })}`, run: run => this.actions.update(now.id, changes, run.context) });
    }
}
