import ConfigManager from "tenshi/config/ConfigManager";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import type { CatalogPrice } from "tenshi/billing/PlanCatalog";

/*
    Per-seat billing (2.1r), the model of GitHub and Google Workspace: a price can be PER SEAT (plan_prices.per_seat). Its amount is what one
    person costs each period, the company buys a number of seats (subscriptions.quantity) and that many people can be in it.

        periodTotal(price, quantity)     what one whole period costs: amount x quantity for a per-seat price, amount for the others

    periodTotal is the ONLY place that multiplies. Everything that charges (the purchase, each renewal, a change), prorates, previews (the
    quotes, next_charge, a coupon), prints a receipt or measures the MRR calls it, so no two of them can disagree by a cent.

    quantity on a subscription:
        null      the plan is not sold by seat: the limit "members" of the plan is the cap, as always
        a number  the seats of the company: this number IS the limit "members" and the one of the plan does not count. It is what was
                  bought on a per-seat price, or what the platform gave with a complimentary plan (of any price)

    A per-seat price exists only where seats exist: in multi-tenant mode with TENANCY.SEATS on. With one of them off it is not listed nor
    sold (npm run doctor says it); a subscription that already has one keeps being charged for the seats it bought.
*/

/** The limit of a plan that counts the people of a company (active members plus pending invitations). */
export const SEATS_METRIC = "members";

/** The most seats one subscription can have. */
export const MAX_SEATS = 100_000;

/** The largest amount of a per-seat price: multiplied by MAX_SEATS it is still an exact number. */
export const MAX_SEAT_AMOUNT = Math.floor(Number.MAX_SAFE_INTEGER / MAX_SEATS);

/** Whether per-seat prices can be sold now (read live: TENANCY.SEATS changes without a restart). */
export function seatPricingAvailable(): boolean {
    return isMultiTenant() && ConfigManager.getInstance().getConfig().TENANCY.SEATS === true;
}

/** Whether [quantity] is a number of seats that can be bought (a whole number from 1 to MAX_SEATS). */
export function isSeatQuantity(quantity: unknown): quantity is number {
    return typeof quantity === "number" && Number.isInteger(quantity) && quantity >= 1 && quantity <= MAX_SEATS;
}

/** The seats [price] charges for (1 or more), or null when it is not a per-seat price (there is nothing to multiply). */
export function chargedSeats(price: Pick<CatalogPrice, "perSeat"> | null | undefined, quantity: number | null | undefined): number | null {
    if (price?.perSeat !== true) return null;
    return Math.max(1, Math.trunc(Number(quantity ?? 1)) || 1);
}

/** What one whole period of [price] costs with [quantity] seats, in minor units (see the top: the only place that multiplies). */
export function periodTotal(price: Pick<CatalogPrice, "amount" | "perSeat">, quantity: number | null | undefined): number {
    const seats = chargedSeats(price, quantity);
    if (seats === null) return price.amount;
    const total = price.amount * seats;
    if (!Number.isSafeInteger(total)) throw new RangeError("The total of the seats is too large to be exact");
    return total;
}

/** The limits of a plan for an owner with [quantity] seats: its seats take the place of the limit "members" (null: the limits as they are). */
export function limitsWithSeats(limits: Readonly<Record<string, number>>, quantity: number | null | undefined): Record<string, number> {
    return quantity === null || quantity === undefined ? { ...limits } : { ...limits, [SEATS_METRIC]: Number(quantity) };
}
