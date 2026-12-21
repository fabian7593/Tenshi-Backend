/*
    The errors of the credits. Each one has a code, so the routes answer the right status
    without reading texts (see tenshi/builtin/credits/utils/answerCreditError.ts):

        insufficient_credits     402  not enough available credits (buy a pack or wait for the next period; a client of an agency asks its agency)
        not_found                404  the pack, the rate, the wallet or the reservation does not exist
        invalid                  400  a field of the request is wrong (the message says which)
        in_use / below_zero      409  the default rate cannot be deleted; an adjustment would leave less than 0
        idempotency_key_reused   422  the same Idempotency-Key with another request
        auto_pay_unavailable     409  3.1.3: the platform or the plan does not offer that automatic payment
        no_payment_method        409  3.1.3: an automatic payment needs a principal card that can be charged by itself
        payment_failed           402  3.1.3: a charge of the overage failed: the AI waits until it is paid (retry)
        cap_reached              402  3.1.5: a monthly cap the owner set is used up (of the wallet, or of the person)
        caps_unavailable         409  3.1.5: CREDITS.CAPS.ENABLED is off
        paid_by_agency           409  the agency of this workspace pays its credits: nothing of them is bought, chosen or capped here
*/

import { RuleError } from "@TenshiJS/errors/RuleError";

export type CreditErrorCode = "insufficient_credits" | "not_found" | "invalid" | "in_use" | "below_zero" | "idempotency_key_reused"
    | "auto_pay_unavailable" | "no_payment_method" | "payment_failed" | "cap_reached" | "caps_unavailable" | "paid_by_agency";

/** 3.1.5: the monthly cap that refused a call (CreditError "cap_reached"). */
export interface CapRefusal {
    /** wallet: the cap of the whole wallet (the company); person: the cap of the person who made the call */
    cap: "wallet" | "person";
    /** Where the cap came from: the wallet, the role of the person, or its own exception */
    source: "wallet" | "role" | "user";
    /** The credits a month (0 = no credits at all) */
    limit: number;
    /** What was used this month before the call */
    used: number;
    /** When the cap starts again (the first day of the next month, UTC) */
    resetsAt: Date;
}

export class CreditError extends RuleError<CreditErrorCode> {
    /** insufficient_credits: what the owner had available when the action was refused (null: not known). */
    public available: number | null = null;

    /** cap_reached: the cap that refused the call. */
    public cap: CapRefusal | null = null;

    /** The name of the agency that pays the credits of the client workspace that was refused (null: it is not one). */
    public agency: string | null = null;

    /** Says which agency pays the credits; returns the same error so it can be thrown. */
    withAgency(agency: string): this {
        this.agency = agency;
        return this;
    }

    /** Says which cap refused the call; returns the same error so it can be thrown. */
    withCap(cap: CapRefusal): this {
        this.cap = cap;
        return this;
    }

    /** Says what the owner had available; returns the same error so it can be thrown. */
    withAvailable(available: number): this {
        this.available = available;
        return this;
    }
}
