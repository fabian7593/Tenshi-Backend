import { EntityManager } from "typeorm";
import { PlanFilePart, PlanFileReview, changedFields, checkKeys, checked, emptyReview, fieldsText, isArchived, itemsOf } from "@TenshiJS/billing/PlanFile";
import { CouponAdminService } from "@TenshiJS/builtin/billing/services/CouponAdminService";
import { CouponInput, parseCouponBody } from "@TenshiJS/builtin/billing/validations/CouponValidations";
import { StoredCoupon, couponText, couponToFile, jsonList, storedCoupons } from "@TenshiJS/builtin/billing/utils/PlanFileRows";

/*
    The coupons of plans.json (tenshi/billing/PlanFile.ts says how the file is read). What a coupon takes off and for how long never
    changes, because people have it already: a file that changes it is refused and says to use another code. The prices a coupon is
    limited to (applies_to_prices) are ids of one database, so they are not in the file and they stay as they are.
*/

const COUPON_KEYS = ["code", "name", "status", "discount_type", "percent_off", "amount_off", "currency", "duration", "duration_periods",
                     "max_redemptions", "max_per_owner", "expires_at", "applies_to_plans"];

/** What is set when a coupon is created and never changes. */
const TERMS: ReadonlyArray<string> = ["discount_type", "percent_off", "amount_off", "currency", "duration", "duration_periods"];

/** The section coupons of the file. */
export class CouponFileService implements PlanFilePart {
    readonly sections = ["coupons"];

    constructor(private readonly coupons: CouponAdminService = new CouponAdminService()) {}

    /** The coupons that work, as the file writes them. */
    async export(manager: EntityManager): Promise<Record<string, unknown>> {
        return { coupons: (await storedCoupons(manager)).filter(coupon => !coupon.deleted && coupon.status === "active").map(couponToFile) };
    }

    /** What the section changes. */
    async review(file: Record<string, unknown>, manager: EntityManager): Promise<PlanFileReview> {
        const review = emptyReview();
        const items = itemsOf(file, "coupons", review);
        if (items === null) return review;
        const stored = await storedCoupons(manager);
        const planCodes = await this.planCodes(file, manager);
        const seen = new Set<string>();
        items.forEach((item, index) => {
            const code = typeof item.code === "string" ? item.code.trim().toUpperCase() : "";
            const where = `coupons[${index}]${code !== "" ? ` (${code})` : ""}`;
            checkKeys(item, COUPON_KEYS, where, review);
            if (seen.has(code)) review.problems.push(`coupons: "${code}" is twice in the file`);
            seen.add(code);
            const now = stored.find(coupon => coupon.code === code);
            if (isArchived(item, where, review)) this.reviewArchived(code, where, now, review);
            else this.reviewCoupon(item, where, now, planCodes, review);
        });
        const missing = stored.filter(coupon => !coupon.deleted && coupon.status === "active" && !seen.has(coupon.code)).map(coupon => `"${coupon.code}"`);
        if (missing.length > 0) review.notes.push(`coupons of the database that are not in the file: ${missing.join(", ")}. They stay as they are ("status": "archived" stops one)`);
        return review;
    }

    /** The plans a coupon can name: the ones of the database and the ones of this file. */
    private async planCodes(file: Record<string, unknown>, manager: EntityManager): Promise<Set<string>> {
        const rows: Array<{ code: string }> = await manager.query("SELECT code FROM plans WHERE is_deleted = 0");
        const inFile = Array.isArray(file.plans) ? file.plans.map((plan: any) => String(plan?.code ?? "")) : [];
        return new Set([...rows.map(row => String(row.code)), ...inFile]);
    }

    private reviewArchived(code: string, where: string, now: StoredCoupon | undefined, review: PlanFileReview): void {
        if (now === undefined) review.notes.push(`${where}: there is no coupon with that code, so there is nothing to archive`);
        else if (now.deleted || now.status === "archived") review.unchanged++;
        else review.changes.push({ sign: "-", text: `coupon ${code}: archived, nobody else can use it (who has it keeps its discount)`, run: run => this.coupons.archive(now.id, run.context) });
    }

    private reviewCoupon(item: Record<string, unknown>, where: string, now: StoredCoupon | undefined, planCodes: Set<string>, review: PlanFileReview): void {
        const input = checked(where, review, () => parseCouponBody(item, true));
        if (input === null) return;
        const unknown = jsonList(input.applies_to_plans).filter(code => !planCodes.has(code));
        if (unknown.length > 0) review.problems.push(`${where}: applies_to_plans has ${unknown.map(code => `"${code}"`).join(", ")}, and there is no plan with that code`);
        if (now === undefined) {
            review.changes.push({ sign: "+", text: `coupon ${input.code}: ${couponText(input)}`, run: async run => { await this.coupons.create(input, run.context); } });
        } else if (now.deleted || now.status === "archived") {
            review.problems.push(`${where}: that coupon was ${now.deleted ? "deleted" : "archived"}, and a code is not used again: use another one`);
        } else {
            this.reviewExisting(input, where, now, review);
        }
    }

    private reviewExisting(input: CouponInput, where: string, now: StoredCoupon, review: PlanFileReview): void {
        const before = now as unknown as Record<string, unknown>;
        const terms = TERMS.filter(key => ((input as Record<string, unknown>)[key] ?? null) !== (before[key] ?? null));
        if (terms.length > 0) {
            review.problems.push(`${where}: ${terms.join(", ")} of a coupon never changes, because people have it already: archive it and create another one with another code`);
            return;
        }
        const rest = Object.fromEntries(Object.entries(input).filter(([key]) => key !== "code" && !TERMS.includes(key)));
        const changes: CouponInput = changedFields(before, rest);
        if (Object.keys(changes).length === 0) review.unchanged++;
        else review.changes.push({ sign: "~", text: `coupon ${now.code}: ${fieldsText(before, { ...changes })}`, run: run => this.coupons.update(now.id, changes, run.context) });
    }
}
