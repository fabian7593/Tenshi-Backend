import { EntityManager } from "typeorm";
import { quoteIdentifier } from "@TenshiJS/persistance/MigrationHelpers";
import { Plan } from "@TenshiJS/entity/Plan";
import { PlanPrice } from "@TenshiJS/entity/PlanPrice";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { marginGuard } from "@TenshiJS/ai/margin/MarginGuard";
import { getMarginService } from "@TenshiJS/ai/margin/MarginService";
import { bumpStamp } from "@TenshiJS/cache/VersionStamps";
import { getPlanCatalog } from "@TenshiJS/billing/PlanCatalog";
import { isModuleLoaded } from "@TenshiJS/modules/ModuleRegistry";
import { translationsAfter } from "@TenshiJS/i18n/Translations";
import { BillingRuleError, PlanInput, PriceInput } from "@TenshiJS/builtin/billing/validations/PlanValidations";

/*
    The admin side of the plans and their prices. Every change is one transaction that
    also moves the version stamp "plans" (every process reads the plans again) and publishes an
    event the audit always writes (plan.created, plan.archived, plan_price.deleted...).

    The rules:
      - the code of a plan never changes (subscriptions and payments keep it);
      - only one plan is the default one (is_default): marking another one unmarks the old one;
      - a price that was already used (a subscription or a payment has it) is never edited nor
        deleted: it is archived and a new one is created, so the history says what was sold;
      - a plan that was used is never deleted (archive it): an archived plan or price is not sold any
        more, and the subscriptions on it keep it;
      - nothing is deleted from the tables: delete = is_deleted (only for what nobody used).
*/

const notFound = (what: string) => new BillingRuleError("not_found", `The ${what} does not exist`);

export class PlanAdminService {

    /** The plan [id] (not deleted) locked until the commit, or not_found. */
    private async lockPlan(manager: EntityManager, id: number): Promise<Plan> {
        const rows = await manager.query("SELECT * FROM plans WHERE id = ? AND is_deleted = 0 FOR UPDATE", [id]);
        if (rows.length === 0) throw notFound("plan");
        // The driver may answer a JSON column as a text: kept parsed, so saving the plan writes it once
        return Object.assign(new Plan(), rows[0], { translations: translationsAfter(rows[0].translations, undefined) });
    }

    /** The price [id] (not deleted) locked until the commit, or not_found. */
    private async lockPrice(manager: EntityManager, id: number): Promise<PlanPrice> {
        const rows = await manager.query("SELECT * FROM plan_prices WHERE id = ? AND is_deleted = 0 FOR UPDATE", [id]);
        if (rows.length === 0) throw notFound("price");
        return Object.assign(new PlanPrice(), rows[0], { amount: Number(rows[0].amount) });
    }

    /** Whether a subscription or a payment has the plan [code]. */
    async planInUse(manager: EntityManager, code: string): Promise<boolean> {
        if ((await manager.query("SELECT id FROM subscriptions WHERE plan_code = ? LIMIT 1", [code])).length > 0) return true;
        return isModuleLoaded("payments") && (await manager.query("SELECT id FROM payments WHERE plan_code = ? LIMIT 1", [code])).length > 0;
    }

    /** Whether a subscription (now or scheduled) or a payment has the price [id]. */
    async priceInUse(manager: EntityManager, id: number): Promise<boolean> {
        if ((await manager.query("SELECT id FROM subscriptions WHERE price_id = ? OR scheduled_price_id = ? LIMIT 1", [id, id])).length > 0) return true;
        return isModuleLoaded("payments") && (await manager.query("SELECT id FROM payments WHERE price_id = ? LIMIT 1", [id])).length > 0;
    }

    /**
     * Runs [work] in one transaction that moves the stamp "plans"; the cache of this process is emptied after the commit.
     * 3.1.2: before the commit, a change that would make a plan give away AI (or a model lose its margin) is refused;
     * [work] says which plan it touched (touch), so a plan that was already wrong must be fixed when it is edited.
     */
    private async change<T>(work: (manager: EntityManager, touch: (planId: number) => void) => Promise<T>): Promise<T> {
        const result = await withTransaction(async (manager) => {
            const before = await marginGuard.before(manager);
            let touched: number | null = null;
            const value = await work(manager, planId => { touched = planId; });
            const problems = await marginGuard.changeProblems(manager, before, touched);
            if (problems.length > 0) throw new BillingRuleError("ai_at_a_loss", `This change would sell AI at a loss: ${problems.join("; ")}`);
            await bumpStamp("plans", manager);
            return value;
        });
        getPlanCatalog().invalidate();
        getMarginService().invalidate();
        return result;
    }

    //*************************************** */
    //   Plans
    //*************************************** */

    async createPlan(input: PlanInput, context: EventContext): Promise<number> {
        return this.change(async (manager) => {
            if ((await manager.query("SELECT id FROM plans WHERE code = ?", [input.code])).length > 0) {
                throw new BillingRuleError("code_taken", `There is already a plan with the code "${input.code}" (also an archived or deleted one)`);
            }
            if (input.isDefault) await manager.query("UPDATE plans SET is_default = 0 WHERE is_default = 1");
            const plan = await manager.save(Plan, Object.assign(new Plan(), {
                code: input.code, name: input.name, description: input.description ?? null,
                translations: translationsAfter(null, input.translations), is_public: input.isPublic ?? true,
                is_default: input.isDefault ?? false, sort_order: input.sortOrder ?? 0, status: "active",
            }));
            await this.writeSets(manager, plan.id, input);
            await eventBus.publish("plan.created", { id: plan.id, planId: plan.id, planCode: plan.code,
                changes: { name: plan.name, ...(plan.translations ? { translations: plan.translations } : {}), is_public: plan.is_public, is_default: plan.is_default, limits: input.limits ?? {}, features: input.features ?? [], credits: input.credits ?? {}, credits_rollover: input.creditsRollover ?? {}, credits_overage: input.creditsOverage ?? {} }, context });
            return plan.id;
        });
    }

    /** Changes the fields of a plan (a plan has no money: it can always be edited; its prices cannot once used). */
    async updatePlan(id: number, input: PlanInput, context: EventContext): Promise<void> {
        await this.change(async (manager, touch) => {
            touch(id);
            const plan = await this.lockPlan(manager, id);
            const changes: Record<string, unknown> = {};
            const set = (field: keyof Plan, value: unknown) => {
                if (value !== undefined) { changes[field as string] = value; (plan as any)[field] = value; }
            };
            set("name", input.name);
            set("description", input.description);
            if (input.translations !== undefined) set("translations", translationsAfter(plan.translations, input.translations));
            set("is_public", input.isPublic);
            set("is_default", input.isDefault);
            set("sort_order", input.sortOrder);
            if (input.isDefault === true) await manager.query("UPDATE plans SET is_default = 0 WHERE is_default = 1 AND id <> ?", [id]);
            await manager.save(Plan, plan);
            await this.writeSets(manager, id, input);
            for (const key of ["limits", "features", "credits"] as const) {
                if (input[key] !== undefined) changes[key] = input[key];
            }
            if (input.creditsRollover !== undefined) changes.credits_rollover = input.creditsRollover;
            if (input.creditsOverage !== undefined) changes.credits_overage = input.creditsOverage;
            await eventBus.publish("plan.updated", { id, planId: id, planCode: plan.code, changes, context });
        });
    }

    /** Not sold any more (its subscriptions keep it); it cannot be undone (create another plan). */
    async archivePlan(id: number, context: EventContext): Promise<void> {
        await this.change(async (manager) => {
            const plan = await this.lockPlan(manager, id);
            if (plan.status === "archived") throw new BillingRuleError("invalid", "The plan is already archived");
            if (Number(plan.is_default) === 1) throw new BillingRuleError("invalid", "The default plan cannot be archived: mark another plan as is_default first");
            await manager.query("UPDATE plans SET status = 'archived', archived_date = ? WHERE id = ?", [new Date(), id]);
            await eventBus.publish("plan.archived", { id, planId: id, planCode: plan.code, changes: { status: "archived" }, context });
        });
    }

    /** Only a plan nobody used (is_deleted, with its prices); a used one is archived instead (409). */
    async deletePlan(id: number, context: EventContext): Promise<void> {
        await this.change(async (manager) => {
            const plan = await this.lockPlan(manager, id);
            if (await this.planInUse(manager, plan.code)) {
                throw new BillingRuleError("in_use", "This plan was already used by a subscription or a payment: archive it (POST /plan/archive?id=) instead");
            }
            if (Number(plan.is_default) === 1) throw new BillingRuleError("invalid", "The default plan cannot be deleted: mark another plan as is_default first");
            await manager.query("UPDATE plans SET is_deleted = 1 WHERE id = ?", [id]);
            await manager.query("UPDATE plan_prices SET is_deleted = 1 WHERE plan_id = ?", [id]);
            await eventBus.publish("plan.deleted", { id, planId: id, planCode: plan.code, changes: { is_deleted: true }, context });
        });
    }

    /**
     * Writes the limits, features and credits that [input] sends (each list replaces the old one).
     * A row that is not in the new list is marked is_deleted; one that comes back is used again.
     */
    private async writeSets(manager: EntityManager, planId: number, input: PlanInput): Promise<void> {
        if (input.limits !== undefined) {
            await manager.query("UPDATE plan_limits SET is_deleted = 1 WHERE plan_id = ?", [planId]);
            for (const [metric, limit] of Object.entries(input.limits)) {
                await manager.query("INSERT INTO plan_limits (plan_id, metric, limit_value, is_deleted) VALUES (?, ?, ?, 0) " +
                    "ON DUPLICATE KEY UPDATE limit_value = VALUES(limit_value), is_deleted = 0", [planId, metric, limit]);
            }
        }
        if (input.features !== undefined) {
            await manager.query("UPDATE plan_features SET is_deleted = 1 WHERE plan_id = ?", [planId]);
            for (const feature of input.features) {
                await manager.query("INSERT INTO plan_features (plan_id, feature, is_deleted) VALUES (?, ?, 0) ON DUPLICATE KEY UPDATE is_deleted = 0", [planId, feature]);
            }
        }
        if (input.credits !== undefined) {
            await manager.query("UPDATE plan_credits SET is_deleted = 1 WHERE plan_id = ?", [planId]);
            for (const [type, credits] of Object.entries(input.credits)) {
                await manager.query("INSERT INTO plan_credits (plan_id, credit_type, credits, is_deleted) VALUES (?, ?, ?, 0) " +
                    "ON DUPLICATE KEY UPDATE credits = VALUES(credits), is_deleted = 0", [planId, type, credits]);
            }
        }
        // 3.1.3: what is kept for the next period, and what may be used and paid later
        await this.writeCreditColumn(manager, planId, "rollover_max", "credits_rollover", input.creditsRollover);
        await this.writeCreditColumn(manager, planId, "overage_max", "credits_overage", input.creditsOverage);
    }

    /** 3.1.3: a number per kind of credits the plan gives ([values] replaces them all; undefined = nothing changes). */
    private async writeCreditColumn(manager: EntityManager, planId: number, column: "rollover_max" | "overage_max", field: string,
                                    values: Record<string, number> | undefined): Promise<void> {
        if (values === undefined) return;
        const given: Array<{ credit_type: string }> = await manager.query("SELECT credit_type FROM plan_credits WHERE plan_id = ? AND is_deleted = 0 AND credits > 0", [planId]);
        const kinds = new Set(given.map(row => String(row.credit_type)));
        const wrong = Object.entries(values).filter(([type, value]) => value > 0 && !kinds.has(type)).map(([type]) => type);
        if (wrong.length > 0) throw new BillingRuleError("invalid", `${field} names credits the plan does not give: ${wrong.join(", ")} (set them in credits first)`);
        await manager.query(`UPDATE plan_credits SET ${quoteIdentifier(column)} = 0 WHERE plan_id = ?`, [planId]);
        for (const [type, value] of Object.entries(values)) {
            await manager.query(`UPDATE plan_credits SET ${quoteIdentifier(column)} = ? WHERE plan_id = ? AND credit_type = ?`, [value, planId, type]);
        }
    }

    //*************************************** */
    //   Prices
    //*************************************** */

    async createPrice(input: PriceInput, context: EventContext): Promise<number> {
        return this.change(async (manager, touch) => {
            const plan = await this.lockPlan(manager, input.planId as number);
            touch(plan.id);
            if (plan.status === "archived") throw new BillingRuleError("invalid", "The plan is archived: it takes no new prices");
            const price = await manager.save(PlanPrice, Object.assign(new PlanPrice(), this.priceColumns(input), { plan_id: plan.id, status: "active" }));
            await eventBus.publish("plan_price.created", { id: price.id, planId: plan.id, planCode: plan.code, changes: this.priceColumns(input), context });
            return price.id;
        });
    }

    /** Only a price nobody used yet; a used one answers 409 (archive it and create another). */
    async updatePrice(id: number, input: PriceInput, context: EventContext): Promise<void> {
        await this.change(async (manager, touch) => {
            const price = await this.lockPrice(manager, id);
            if (await this.priceInUse(manager, id)) {
                throw new BillingRuleError("in_use",
                    "This price was already used by a subscription or a payment, so it is never edited: archive it (POST /plan_price/archive?id=) and create a new one");
            }
            if (price.status === "archived") throw new BillingRuleError("invalid", "An archived price is not edited: create a new one");
            const plan = await this.lockPlan(manager, price.plan_id);
            touch(plan.id);
            await manager.save(PlanPrice, Object.assign(price, this.priceColumns(input)));
            await eventBus.publish("plan_price.updated", { id, planId: plan.id, planCode: plan.code, changes: this.priceColumns(input), context });
        });
    }

    /** Not sold any more; the subscriptions on it keep it. */
    async archivePrice(id: number, context: EventContext): Promise<void> {
        await this.change(async (manager) => {
            const price = await this.lockPrice(manager, id);
            if (price.status === "archived") throw new BillingRuleError("invalid", "The price is already archived");
            const plan = await this.lockPlan(manager, price.plan_id);
            await manager.query("UPDATE plan_prices SET status = 'archived', archived_date = ? WHERE id = ?", [new Date(), id]);
            await eventBus.publish("plan_price.archived", { id, planId: plan.id, planCode: plan.code, changes: { status: "archived" }, context });
        });
    }

    /** Only a price nobody used (is_deleted); a used one answers 409 (archive it). */
    async deletePrice(id: number, context: EventContext): Promise<void> {
        await this.change(async (manager) => {
            const price = await this.lockPrice(manager, id);
            if (await this.priceInUse(manager, id)) {
                throw new BillingRuleError("in_use", "This price was already used by a subscription or a payment: archive it (POST /plan_price/archive?id=) instead");
            }
            const plan = await this.lockPlan(manager, price.plan_id);
            await manager.query("UPDATE plan_prices SET is_deleted = 1 WHERE id = ?", [id]);
            await eventBus.publish("plan_price.deleted", { id, planId: plan.id, planCode: plan.code, changes: { is_deleted: true }, context });
        });
    }

    private priceColumns(input: PriceInput): Record<string, unknown> {
        return {
            type: input.type, amount: input.amount, per_seat: input.perSeat, currency: input.currency, interval: input.interval, interval_count: input.intervalCount,
            period_count: input.periodCount, trial_days: input.trialDays, sort_order: input.sortOrder,
            provider_price_ids: input.providerPriceIds && Object.keys(input.providerPriceIds).length > 0 ? JSON.stringify(input.providerPriceIds) : null,
        };
    }
}
