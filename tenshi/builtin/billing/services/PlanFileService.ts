import { isDeepStrictEqual } from "util";
import { EntityManager } from "typeorm";
import { parseTranslations, storedTranslations, translationsAfter } from "@TenshiJS/i18n/Translations";
import {
    PlanFilePart, PlanFileReview, changedFields, checkKeys, checked, emptyReview, fieldsText, isArchived, itemsOf, withoutOffLanguages,
} from "@TenshiJS/billing/PlanFile";
import { PlanAdminService } from "@TenshiJS/builtin/billing/services/PlanAdminService";
import { PlanInput, PriceInput, parsePlanBody, parsePriceBody } from "@TenshiJS/builtin/billing/validations/PlanValidations";
import { StoredPlan, StoredPrice, planSetsText, planToFile, priceText, storedPlans } from "@TenshiJS/builtin/billing/utils/PlanFileRows";

/*
    The plans and their prices of plans.json (tenshi/billing/PlanFile.ts says how the file is read). review() compares the file with the
    database and answers the changes, each one with the call of PlanAdminService that makes it.

    The rules of the money, the same of the API:
      - a price somebody used is never edited: the old one is archived (its subscriptions keep it) and a new one is created;
      - a plan is never deleted: "status": "archived" stops selling it, and its subscriptions keep it;
      - there is always one default plan. It is the plan of who has no subscription, and without one nothing has a limit: a file that
        would leave none is refused. A product with no free plan has a default plan that is not public, with its limits at 0.
*/

const PLAN_KEYS = ["code", "name", "description", "translations", "status", "is_public", "is_default", "sort_order", "limits", "features", "credits", "credits_rollover", "credits_overage", "prices"];
const PRICE_KEYS = ["type", "amount", "currency", "interval", "interval_count", "period_count", "trial_days", "per_seat", "sort_order", "provider_price_ids"];

/** One plan of the file after the parser read it. */
interface WantedPlan {
    code: string;
    where: string;
    input: PlanInput;
    archived: boolean;
    /** null: the file does not say its prices, they stay */
    prices: WantedPrice[] | null;
}

/** One price of the file. What the file does not say is not compared. */
interface WantedPrice {
    input: PriceInput;
    saysOrder: boolean;
    saysIds: boolean;
}

/** The place of a price in its plan (monthly in USD, per seat...): another amount in the same place is a change of that price. */
const placeOf = (price: PriceInput): string => JSON.stringify([price.type, price.currency, price.interval, price.intervalCount, price.periodCount, price.perSeat]);

/** What a price sells: two prices with the same terms are the same price. */
const termsOf = (price: PriceInput): string => JSON.stringify([placeOf(price), price.amount, price.trialDays]);

/** Its ids at the providers, in a fixed order. */
const idsOf = (price: PriceInput): string => JSON.stringify(Object.entries(price.providerPriceIds ?? {}).sort(([a], [b]) => a.localeCompare(b)));

/** The section plans of the file. */
export class PlanFileService implements PlanFilePart {
    readonly sections = ["plans"];

    constructor(private readonly plans: PlanAdminService = new PlanAdminService()) {}

    /** The plans on sale, as the file writes them. */
    async export(manager: EntityManager): Promise<Record<string, unknown>> {
        return { plans: (await storedPlans(manager)).filter(plan => !plan.deleted && plan.status === "active").map(planToFile) };
    }

    /** What the section changes. */
    async review(file: Record<string, unknown>, manager: EntityManager): Promise<PlanFileReview> {
        const review = emptyReview();
        const items = itemsOf(file, "plans", review);
        if (items === null) return review;
        const stored = await storedPlans(manager);
        const wanted = items.map((item, index) => this.wantedPlan(item, index, stored, review)).filter((plan): plan is WantedPlan => plan !== null);
        this.checkCodes(wanted, stored, review);
        this.checkDefault(wanted, stored, review);
        // The next default plan goes first: from then on the old one can be archived
        for (const plan of [...wanted].sort((a, b) => Number(b.input.isDefault === true) - Number(a.input.isDefault === true))) {
            const now = stored.find(item => item.code === plan.code);
            if (plan.archived) await this.reviewArchived(plan, now, manager, review);
            else if (now === undefined) this.reviewNew(plan, review);
            else await this.reviewExisting(plan, now, manager, review);
        }
        return review;
    }

    //*************************************** */
    //   Reading the file
    //*************************************** */

    /** The plan [item] checked by the parser of the API, or null when it has a problem. */
    private wantedPlan(item: Record<string, unknown>, index: number, stored: StoredPlan[], review: PlanFileReview): WantedPlan | null {
        const code = typeof item.code === "string" ? item.code.trim() : "";
        const where = `plans[${index}]${code !== "" ? ` (${code})` : ""}`;
        checkKeys(item, PLAN_KEYS, where, review);
        if (isArchived(item, where, review)) return { code, where, input: { code }, archived: true, prices: null };
        // An existing plan says only what changes; a new one needs its name, and takes its place in the file
        const now = stored.find(plan => plan.code === code);
        const body = withoutOffLanguages({ ...(now !== undefined ? { name: now.name } : { sort_order: index }), ...item }, where, review);
        const input = checked(where, review, () => parsePlanBody(body, true));
        const prices = this.wantedPrices(item, where, review);
        return input === null ? null : { code, where, input, archived: false, prices };
    }

    private wantedPrices(plan: Record<string, unknown>, where: string, review: PlanFileReview): WantedPrice[] | null {
        const items = itemsOf(plan, "prices", review, where);
        if (items === null) return null;
        return items.map((item, index): WantedPrice | null => {
            const place = `${where}.prices[${index}]`;
            checkKeys(item, PRICE_KEYS, place, review);
            const input = checked(place, review, () => parsePriceBody({ sort_order: index, ...item }, false));
            return input === null ? null : { input, saysOrder: item.sort_order !== undefined, saysIds: item.provider_price_ids !== undefined };
        }).filter((price): price is WantedPrice => price !== null);
    }

    /** No code twice, nothing back from the archive, and which plans of the database the file does not have. */
    private checkCodes(wanted: WantedPlan[], stored: StoredPlan[], review: PlanFileReview): void {
        const codes = wanted.map(plan => plan.code);
        [...new Set(codes.filter((code, index) => codes.indexOf(code) !== index))].forEach(code => review.problems.push(`plans: "${code}" is twice in the file`));
        for (const plan of wanted.filter(item => !item.archived)) {
            const now = stored.find(item => item.code === plan.code);
            if (now?.deleted) review.problems.push(`${plan.where}: a plan with that code was deleted, and a code is not used again: use another one`);
            else if (now?.status === "archived") review.problems.push(`${plan.where}: that plan is archived and is not sold again: use another code, or "status": "archived" to leave it as it is`);
        }
        const missing = stored.filter(plan => !plan.deleted && plan.status === "active" && !codes.includes(plan.code)).map(plan => plan.code);
        if (missing.length > 0) {
            review.notes.push(`plans of the database that are not in the file: ${missing.map(code => `"${code}"`).join(", ")}. They stay as they are, still on sale. ` +
                              `To stop selling one, add { "code": "${missing[0]}", "status": "archived" } to the file`);
        }
    }

    /** One plan is the default one when the file is applied, and it limits what the others limit. */
    private checkDefault(wanted: WantedPlan[], stored: StoredPlan[], review: PlanFileReview): void {
        const marked = wanted.filter(plan => plan.input.isDefault === true);
        if (marked.length > 1) review.problems.push(`plans: only one plan can have "is_default": true (${marked.map(plan => plan.code).join(", ")} have it)`);
        const today = stored.find(plan => plan.isDefault && !plan.deleted);
        const loses = today !== undefined && wanted.some(plan => plan.code === today.code && (plan.archived || plan.input.isDefault === false));
        const code = marked[0]?.code ?? (loses ? undefined : today?.code);
        if (code === undefined) {
            review.problems.push('plans: one plan must have "is_default": true. It is the plan of who has no subscription, and without it nothing has a limit. ' +
                'For a product with no free plan: a plan with "is_default": true, "is_public": false and its limits at 0');
            return;
        }
        const limitsOf = (plan: string) => wanted.find(item => item.code === plan)?.input.limits ?? stored.find(item => item.code === plan)?.limits ?? {};
        const limited = new Set(wanted.filter(plan => !plan.archived).flatMap(plan => Object.keys(limitsOf(plan.code))));
        const free = [...limited].filter(metric => limitsOf(code)[metric] === undefined);
        if (free.length > 0) review.notes.push(`the default plan "${code}" has no limit for ${free.join(", ")}: who does not pay has it without a limit (0 gives none)`);
    }

    //*************************************** */
    //   Plans
    //*************************************** */

    private reviewNew(plan: WantedPlan, review: PlanFileReview): void {
        review.changes.push({
            sign: "+", text: `plan ${plan.code}: "${plan.input.name}"${plan.input.isDefault === true ? ", the default plan" : ""}${planSetsText(plan.input)}`,
            run: async run => { run.planIds.set(plan.code, await this.plans.createPlan(plan.input, run.context)); },
        });
        (plan.prices ?? []).forEach(price => this.addPrice(plan.code, price.input, review));
        if (plan.prices === null || plan.prices.length === 0) {
            if (plan.input.isDefault !== true) review.notes.push(`plan ${plan.code} has no price, so nobody can buy it (you can give it as a complimentary plan)`);
        }
    }

    private async reviewArchived(plan: WantedPlan, now: StoredPlan | undefined, manager: EntityManager, review: PlanFileReview): Promise<void> {
        if (now === undefined) {
            review.notes.push(`${plan.where}: there is no plan with that code, so there is nothing to archive`);
        } else if (now.deleted || now.status === "archived") {
            review.unchanged++;
        } else {
            const [row] = await manager.query("SELECT COUNT(*) AS total FROM subscriptions WHERE plan_code = ? AND status IN ('trialing', 'active', 'past_due')", [plan.code]);
            const kept = Number(row?.total ?? 0);
            review.changes.push({
                sign: "-", text: `plan ${plan.code}: archived, it is not sold any more and this cannot be undone (${kept === 0 ? "nobody is on it" : `${kept} subscription(s) keep it`})`,
                run: run => this.plans.archivePlan(now.id, run.context),
            });
        }
    }

    private async reviewExisting(plan: WantedPlan, now: StoredPlan, manager: EntityManager, review: PlanFileReview): Promise<void> {
        const changes = planChanges(now, plan.input);
        if (Object.keys(changes).length > 0) {
            const before = { ...now, translations: parseTranslations(now.translations) };
            review.changes.push({ sign: "~", text: `plan ${plan.code}: ${fieldsText(before, { ...changes })}`, run: run => this.plans.updatePlan(now.id, changes, run.context) });
        } else {
            review.unchanged++;
        }
        if (plan.prices !== null) await this.reviewPrices(now, plan.prices, manager, review);
    }

    //*************************************** */
    //   Prices
    //*************************************** */

    /** The whole list of prices of [plan]: the same terms stay, another amount in the same place is a change, and what is not there is archived. */
    private async reviewPrices(plan: StoredPlan, wanted: WantedPrice[], manager: EntityManager, review: PlanFileReview): Promise<void> {
        const left = [...plan.prices];
        const take = (match: (price: StoredPrice) => boolean): StoredPrice | undefined => {
            const at = left.findIndex(match);
            return at < 0 ? undefined : left.splice(at, 1)[0];
        };
        const others = wanted.filter(price => {
            const same = take(item => termsOf(item) === termsOf(price.input) && (!price.saysIds || idsOf(item) === idsOf(price.input)));
            if (same === undefined) return true;
            if (price.saysOrder && same.sortOrder !== price.input.sortOrder) review.notes.push(`price of ${plan.code}: ${priceText(same)} keeps its sort_order ${same.sortOrder} (the admin of the plans changes it)`);
            review.unchanged++;
            return false;
        });
        for (const price of others) {
            const old = take(item => placeOf(item) === placeOf(price.input));
            if (old === undefined) this.addPrice(plan.code, price.input, review, plan.id);
            else await this.replacePrice(plan, old, price, manager, review);
        }
        left.forEach(price => this.archivePrice(plan.code, price, review));
    }

    /** A new price. Without [planId] the plan is created by this same run. */
    private addPrice(code: string, price: PriceInput, review: PlanFileReview, planId?: number): void {
        review.changes.push({ sign: "+", text: `price of ${code}: ${priceText(price)}`, run: async run => {
            await this.plans.createPrice({ ...price, planId: planId ?? run.planIds.get(code) }, run.context);
        } });
    }

    private archivePrice(code: string, price: StoredPrice, review: PlanFileReview): void {
        review.changes.push({ sign: "-", text: `price of ${code}: ${priceText(price)}: archived, not sold any more (who pays it keeps it)`, run: run => this.plans.archivePrice(price.id, run.context) });
    }

    /** [old] becomes [price]: edited when nobody used it, else archived and created again. */
    private async replacePrice(plan: StoredPlan, old: StoredPrice, price: WantedPrice, manager: EntityManager, review: PlanFileReview): Promise<void> {
        const next: PriceInput = { ...price.input, sortOrder: price.saysOrder ? price.input.sortOrder : old.sortOrder };
        if (idsOf(old) !== "[]" && termsOf(old) !== termsOf(next)) {
            review.notes.push(`price of ${plan.code}: ${priceText(next)}: a price of a provider has its own amount and trial. ` +
                (idsOf(old) === idsOf(next) ? "This one has the ids of the old price: create another one at the provider and write its id" : "Check that provider_price_ids has the ids of the new one"));
        }
        if (await this.plans.priceInUse(manager, old.id)) {
            this.archivePrice(plan.code, old, review);
            this.addPrice(plan.code, next, review, plan.id);
        } else {
            review.changes.push({
                sign: "~", text: `price of ${plan.code}: ${priceText(old)} -> ${priceText(next)}${idsOf(old) !== idsOf(next) ? " (other provider ids)" : ""}`,
                run: run => this.plans.updatePrice(old.id, next, run.context),
            });
        }
    }
}

/** The fields of [now] that [input] changes, as updatePlan takes them. */
function planChanges(now: StoredPlan, input: PlanInput): PlanInput {
    const { code: _code, translations, features, ...fields } = input;
    const changes: PlanInput = changedFields(now, fields);
    // Another plan of the file takes its place as the default one, and that is what unmarks it (checkDefault)
    if (changes.isDefault === false) delete changes.isDefault;
    if (features !== undefined && !isDeepStrictEqual([...features].sort(), now.features)) changes.features = features;
    if (translations !== undefined && !isDeepStrictEqual(translationsAfter(now.translations, translations), storedTranslations(parseTranslations(now.translations)))) {
        changes.translations = translations;
    }
    return changes;
}
