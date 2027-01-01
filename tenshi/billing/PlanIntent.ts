import { LessThanOrEqual } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { PlanIntent } from "tenshi/entity/PlanIntent";
import { FieldError, fieldError } from "tenshi/errors/FieldErrors";
import { getPlan } from "tenshi/billing/Plans";
import { hasOwnPlan } from "tenshi/billing/OwnerPlan";
import { MAX_SEATS, isSeatQuantity } from "tenshi/billing/SeatPricing";
import { RuleError } from "tenshi/errors/RuleError";
import type { Language } from "tenshi/i18n/Languages";
import { textIn } from "tenshi/i18n/Translations";

/*
    The plan a person chose before paying (the "plan intent"). A visitor picks a plan on the public price page, registers (maybe with
    Google, maybe confirming the email on another device) and only later pays: the server keeps the choice so it is not lost.

        validatePlanIntent(raw)             { planCode, priceId, quantity } or the problems (the plan exists, is active and public; the price
                                            is one of its prices and is not archived; the seats, only for a per-seat price)
        planIntents.set(userId, raw, language)  puts or replaces the choice (throws PlanIntentError when it is not valid)
        planIntents.saveAtRegistration(...)  the same for a registration, which never fails because of it: an invalid choice is ignored
        planIntents.get(userId, language)   what GET /me/context shows, or null (none, expired, or its plan is gone)
        planIntents.clear(userId)           removes it (it does not fail when there is none)

    The choice belongs to the PERSON (a company may not exist yet). It lasts PLANS.INTENT_TTL_DAYS days from the moment it was chosen:
    reading an expired one deletes it, and every write deletes all the expired ones, so the table never grows without a bound.
    It is cleared by the subscriber of the module billing when a subscription of the person is born or the person picks another plan.
*/

/** Why a choice was refused: the fields carry the stable codes (data.errors). */
export class PlanIntentError extends RuleError<"invalid_request"> {}

/** What GET /me/context answers as plan_intent. */
export interface PlanIntentData {
    plan_code: string;
    price_id: number | null;
    /** 2.1r: the seats chosen for a per-seat price (null: none, or it is not per seat) */
    quantity: number | null;
    plan_name: string;
    created_date: string;
}

/** The same in GET /me/context, which also says whether the payer of the session has a plan already. */
export interface SessionPlanIntent extends PlanIntentData {
    /** true: bought, on trial or given by an admin. The choice is then only an idea of another plan, and nobody is sent to choose again */
    has_plan: boolean;
}

/** A valid choice. */
export interface ValidPlanIntent {
    planCode: string;
    priceId: number | null;
    quantity: number | null;
}

/** The checks of a choice [raw] ({ plan_code, price_id?, quantity? }) against the plans in use. */
export async function validatePlanIntent(raw: unknown): Promise<{ intent: ValidPlanIntent } | { errors: FieldError[] }> {
    const body = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    if (typeof body.plan_code !== "string" || body.plan_code.trim() === "") return { errors: [fieldError("plan_code", "required")] };
    const plan = await getPlan(body.plan_code.trim());
    if (plan === null || plan.status !== "active" || !plan.isPublic) return { errors: [fieldError("plan_code", "not_found")] };
    const prices = plan.prices.filter(price => price.status === "active");
    let priceId: number | null = null;
    if (body.price_id !== undefined && body.price_id !== null) {
        if (typeof body.price_id !== "number" || !Number.isInteger(body.price_id) || body.price_id <= 0) return { errors: [fieldError("price_id", "invalid")] };
        priceId = prices.find(price => price.id === body.price_id)?.id ?? null;
        if (priceId === null) return { errors: [fieldError("price_id", "not_found")] };
    }
    if (body.quantity === undefined || body.quantity === null) return { intent: { planCode: plan.code, priceId, quantity: null } };
    // 2.1r: the same rule as the purchase: only a per-seat price has seats, from 1 to MAX_SEATS
    if (!prices.some(price => price.perSeat && (priceId === null || price.id === priceId))) return { errors: [fieldError("quantity", "invalid")] };
    if (!isSeatQuantity(body.quantity)) return { errors: [fieldError("quantity", "out_of_range", { min: 1, max: MAX_SEATS })] };
    return { intent: { planCode: plan.code, priceId, quantity: body.quantity } };
}

/** What a registration did with the choice it carried. */
export type RegistrationIntentOutcome = { kind: "none" } | { kind: "saved" } | { kind: "ignored"; errors: FieldError[] };

export class PlanIntentService {

    private async manager() {
        return (await Database.getInstance()).manager;
    }

    /** The moment before which a choice has expired. */
    private cutoff(now: Date): Date {
        const days = ConfigManager.getInstance().getConfig().PLANS.INTENT_TTL_DAYS;
        return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    }

    /** Deletes every expired choice (called by the writes). */
    private async purgeExpired(now: Date): Promise<void> {
        await (await this.manager()).delete(PlanIntent, { created_date: LessThanOrEqual(this.cutoff(now)) });
    }

    /** Puts or replaces the choice of [userId] with a valid one; its moment is now (the time to live starts again). */
    private async save(userId: string, intent: ValidPlanIntent, now: Date): Promise<void> {
        const manager = await this.manager();
        await this.purgeExpired(now);
        const current = await manager.findOne(PlanIntent, { where: { user_id: userId } });
        const chosen = { user_id: userId, plan_code: intent.planCode, price_id: intent.priceId, quantity: intent.quantity, created_date: now };
        const row = Object.assign(current ?? new PlanIntent(), chosen);
        try {
            await manager.save(PlanIntent, row);
        } catch (error) {
            // Two saves at the same moment: the second one replaces the first
            if ((error as { code?: string }).code !== "ER_DUP_ENTRY") throw error;
            const raced = await manager.findOne(PlanIntent, { where: { user_id: userId } });
            await manager.save(PlanIntent, Object.assign(raced ?? new PlanIntent(), chosen));
        }
    }

    /** PUT /me/plan_intent: puts or replaces the choice (its plan named in [language]). A choice that is not valid is a PlanIntentError with the fields. */
    async set(userId: string, raw: unknown, language: Language, now: Date = new Date()): Promise<PlanIntentData> {
        const checked = await validatePlanIntent(raw);
        if ("errors" in checked) throw new PlanIntentError("invalid_request", "The plan chosen is not valid").withFields(...checked.errors);
        await this.save(userId, checked.intent, now);
        return (await this.get(userId, language, now))!;
    }

    /** A registration: saves the choice [raw] when there is one and it is valid; an invalid one is ignored (the registration goes on). */
    async saveAtRegistration(userId: string, raw: unknown, now: Date = new Date()): Promise<RegistrationIntentOutcome> {
        if (raw === undefined || raw === null) return { kind: "none" };
        const checked = await validatePlanIntent(raw);
        if ("errors" in checked) return { kind: "ignored", errors: checked.errors };
        await this.save(userId, checked.intent, now);
        return { kind: "saved" };
    }

    /** The choice of [userId] (its plan named in [language]), or null when there is none, it expired (its row is deleted) or its plan does not exist any more. */
    async get(userId: string, language: Language, now: Date = new Date()): Promise<PlanIntentData | null> {
        const manager = await this.manager();
        const row = await manager.findOne(PlanIntent, { where: { user_id: userId } });
        if (row === null) return null;
        const plan = new Date(row.created_date) > this.cutoff(now) ? await getPlan(row.plan_code) : null;
        if (plan === null) {
            await manager.delete(PlanIntent, { id: row.id });
            return null;
        }
        return {
            plan_code: plan.code, price_id: row.price_id === null ? null : Number(row.price_id), quantity: row.quantity === null ? null : Number(row.quantity),
            plan_name: textIn(plan, language).name, created_date: new Date(row.created_date).toISOString(),
        };
    }

    /** The choice of [userId] for its session, where [ownerId] pays: the person in single mode, the company in multi-tenant mode. */
    async ofSession(userId: string, ownerId: string, language: Language): Promise<SessionPlanIntent | null> {
        const intent = await this.get(userId, language);
        return intent === null ? null : { ...intent, has_plan: await hasOwnPlan(ownerId) };
    }

    /** DELETE /me/plan_intent: removes the choice of [userId]; true when there was one. */
    async clear(userId: string): Promise<boolean> {
        const result = await (await this.manager()).delete(PlanIntent, { user_id: userId });
        return Number(result.affected ?? 0) > 0;
    }
}
