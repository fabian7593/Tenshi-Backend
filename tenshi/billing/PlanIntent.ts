import { LessThanOrEqual } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { PlanIntent } from "tenshi/entity/PlanIntent";
import { FieldError, fieldError } from "tenshi/errors/FieldErrors";
import { getPlan } from "tenshi/billing/Plans";
import { RuleError } from "tenshi/errors/RuleError";

/*
    The plan a person chose before paying (the "plan intent"). A visitor picks a plan on the public price page, registers (maybe with
    Google, maybe confirming the email on another device) and only later pays: the server keeps the choice so it is not lost.

        validatePlanIntent(raw)             { planCode, priceId } or the problems (the plan exists, is active and public; the price is
                                            one of its prices and is not archived)
        planIntents.set(userId, raw)        puts or replaces the choice (throws PlanIntentError when it is not valid)
        planIntents.saveAtRegistration(...)  the same for a registration, which never fails because of it: an invalid choice is ignored
        planIntents.get(userId)             what GET /me/context shows, or null (none, expired, or its plan is gone)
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
    plan_name: string;
    created_date: string;
}

/** A valid choice. */
export interface ValidPlanIntent {
    planCode: string;
    priceId: number | null;
}

/** The checks of a choice [raw] ({ plan_code, price_id? }) against the plans in use. */
export async function validatePlanIntent(raw: unknown): Promise<{ intent: ValidPlanIntent } | { errors: FieldError[] }> {
    const body = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    if (typeof body.plan_code !== "string" || body.plan_code.trim() === "") return { errors: [fieldError("plan_code", "required")] };
    const plan = await getPlan(body.plan_code.trim());
    if (plan === null || plan.status !== "active" || !plan.isPublic) return { errors: [fieldError("plan_code", "not_found")] };
    if (body.price_id === undefined || body.price_id === null) return { intent: { planCode: plan.code, priceId: null } };
    if (typeof body.price_id !== "number" || !Number.isInteger(body.price_id) || body.price_id <= 0) return { errors: [fieldError("price_id", "invalid")] };
    const price = plan.prices.find(item => item.id === body.price_id);
    if (price === undefined || price.status !== "active") return { errors: [fieldError("price_id", "not_found")] };
    return { intent: { planCode: plan.code, priceId: price.id } };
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
        const row = Object.assign(current ?? new PlanIntent(), { user_id: userId, plan_code: intent.planCode, price_id: intent.priceId, created_date: now });
        try {
            await manager.save(PlanIntent, row);
        } catch (error) {
            // Two saves at the same moment: the second one replaces the first
            if ((error as { code?: string }).code !== "ER_DUP_ENTRY") throw error;
            const raced = await manager.findOne(PlanIntent, { where: { user_id: userId } });
            await manager.save(PlanIntent, Object.assign(raced ?? new PlanIntent(), { plan_code: intent.planCode, price_id: intent.priceId, created_date: now }));
        }
    }

    /** PUT /me/plan_intent: puts or replaces the choice. A choice that is not valid is a PlanIntentError with the fields. */
    async set(userId: string, raw: unknown, now: Date = new Date()): Promise<PlanIntentData> {
        const checked = await validatePlanIntent(raw);
        if ("errors" in checked) throw new PlanIntentError("invalid_request", "The plan chosen is not valid").withFields(...checked.errors);
        await this.save(userId, checked.intent, now);
        return (await this.get(userId, now))!;
    }

    /** A registration: saves the choice [raw] when there is one and it is valid; an invalid one is ignored (the registration goes on). */
    async saveAtRegistration(userId: string, raw: unknown, now: Date = new Date()): Promise<RegistrationIntentOutcome> {
        if (raw === undefined || raw === null) return { kind: "none" };
        const checked = await validatePlanIntent(raw);
        if ("errors" in checked) return { kind: "ignored", errors: checked.errors };
        await this.save(userId, checked.intent, now);
        return { kind: "saved" };
    }

    /** The choice of [userId], or null when there is none, it expired (its row is deleted) or its plan does not exist any more. */
    async get(userId: string, now: Date = new Date()): Promise<PlanIntentData | null> {
        const manager = await this.manager();
        const row = await manager.findOne(PlanIntent, { where: { user_id: userId } });
        if (row === null) return null;
        const plan = new Date(row.created_date) > this.cutoff(now) ? await getPlan(row.plan_code) : null;
        if (plan === null) {
            await manager.delete(PlanIntent, { id: row.id });
            return null;
        }
        return { plan_code: plan.code, price_id: row.price_id === null ? null : Number(row.price_id), plan_name: plan.name, created_date: new Date(row.created_date).toISOString() };
    }

    /** DELETE /me/plan_intent: removes the choice of [userId]; true when there was one. */
    async clear(userId: string): Promise<boolean> {
        const result = await (await this.manager()).delete(PlanIntent, { user_id: userId });
        return Number(result.affected ?? 0) > 0;
    }
}
