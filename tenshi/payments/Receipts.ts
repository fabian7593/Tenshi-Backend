import { EntityManager } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { Payment } from "tenshi/entity/Payment";
import { Receipt } from "tenshi/entity/Receipt";
import { SubscriptionChange } from "tenshi/entity/BillingRecords";
import { BillingDetails } from "tenshi/entity/BillingDetails";
import { PendingEvents } from "tenshi/billing/BillingEvents";
import { getPrice, planNameOf } from "tenshi/billing/Plans";
import { chargedSeats, periodTotal } from "tenshi/billing/SeatPricing";
import { EventContext } from "tenshi/events/TenshiEvents";
import { systemContext } from "tenshi/events/EventContext";
import { parseMetadata } from "tenshi/payments/PaymentMetadata";
import { Language } from "tenshi/i18n/Languages";
import { textsFor } from "tenshi/i18n/Texts";
import { formatDate, formatMoney, formatNumber } from "tenshi/i18n/Formats";
import { languageOfUser } from "tenshi/i18n/PersonLanguage";

/*
    The receipts: one per succeeded payment that charged something (a payment of amount 0, like the one that saves the card of a
    trial, has none). A receipt is a SNAPSHOT: when it is issued, the seller, the buyer (the billing details of the owner), the lines,
    the discount and the payment are copied into its JSON, so later changes to the plan, the prices or the billing details never
    change a receipt that exists. Only a refund shows afterwards, as a note (it is read from the refunds when the receipt is shown).

    Number: "<PREFIX><YEAR>-<6 digits>" (PAYMENTS.RECEIPTS.PREFIX, the year in PLANS.TIMEZONE). The counter row of the prefix and year
    is locked (FOR UPDATE) inside the transaction of the payment, so two payments at the same moment never get the same number and,
    if the payment rolls back, the number goes back with it: there are no gaps.

        issueFor(payment, manager, events, context)   inside the transaction that marks the payment as succeeded; idempotent
        renderOf(receipt)                             the receipt with its refund notes, for the API and the PDF
*/

export type ReceiptLanguage = Language;

/** What a line is, so the PDF can write it again in another language (a receipt in a language without a font). */
export interface ReceiptLineKind {
    kind: "plan" | "change" | "credits" | "other";
    /** The name of the plan in the language of the receipt, as it was when the receipt was issued */
    name: string | null;
    /** 2.1r.2: the name the plan has without a translation, only when it is another one: for the PDF in another language */
    originalName?: string;
    interval: string | null;
    credits: number | null;
    /** 2.1r: the seats of a per-seat price and what one costs each period, in minor units (only on those lines) */
    seats?: { count: number; unitAmount: number; currency: string };
    /** 2.1r: seats added in the middle of a period: until when this payment pays them (ISO); `seats.count` is then how many were ADDED */
    seatsUntil?: string;
}

export interface ReceiptLine {
    /** The text of the line in the language of the receipt */
    description: string;
    /** The seats of a plan paid per seat (2.1r), 1 in every other line */
    quantity: number;
    /** Minor units of the whole line (the list price, already multiplied by the seats) */
    amount: number;
    /** Receipts issued before 2.1 have none: their text is the one of `description` */
    what?: ReceiptLineKind;
}

export interface ReceiptParty {
    name: string | null;
    tax_id: string | null;
    address: string[];
    email: string | null;
}

/** What the receipt keeps (the JSON of receipts.snapshot). */
export interface ReceiptSnapshot {
    version: 1;
    number: string;
    issued_at: string;
    language: ReceiptLanguage;
    currency: string;
    seller: ReceiptParty;
    buyer: ReceiptParty;
    lines: ReceiptLine[];
    /** What a coupon took off, in minor units */
    discount: number;
    /** What an unused credit of the plan took off, in minor units */
    credit_applied: number;
    /** What was charged */
    total: number;
    payment: { id: number; reference: string; provider: string; provider_payment_id: string | null; method: { brand: string | null; last4: string | null; type?: "card" | "wallet" } | null };
}

/** A number taken from the counter (see ReceiptService.reserveNumber). */
export interface ReservedReceiptNumber {
    prefix: string;
    year: number;
    sequence: number;
    number: string;
}

export interface ReceiptRefundNote {
    amount: number;
    date: string;
}

/** A receipt as it is shown: the snapshot, and the refunds made after it was issued. */
export interface ReceiptView extends ReceiptSnapshot {
    id: number;
    refunds: ReceiptRefundNote[];
    refunded_total: number;
}

const say = textsFor("receipts");

/**
 * The text of a line of the receipt in a language (tenshi/data/json/i18n/receipts.<language>.json). [display] "code" writes the price of a
 * seat with the code of its currency, for a PDF whose font does not have the sign.
 */
export function receiptLineText(language: ReceiptLanguage, what: ReceiptLineKind, display: "symbol" | "code" = "symbol"): string {
    const { kind, name, interval, credits } = what;
    if (kind === "change" && what.seats && what.seatsUntil) {
        return say(language, what.seats.count === 1 ? "line.addedSeatsOne" : "line.addedSeatsOther", {
            name: name ?? say(language, "line.planNoName"), count: formatNumber(what.seats.count, language),
            price: formatMoney(what.seats.unitAmount, what.seats.currency, language, display),
            date: formatDate(what.seatsUntil, language, ConfigManager.getInstance().getConfig().PLANS.TIMEZONE),
        });
    }
    const seats = what.seats ? say(language, what.seats.count === 1 ? "line.seatsOne" : "line.seatsOther", {
        count: formatNumber(what.seats.count, language), price: formatMoney(what.seats.unitAmount, what.seats.currency, language, display),
    }) : null;
    if (kind === "plan") {
        const plan = name ?? say(language, "line.planNoName");
        const text = interval === "month" || interval === "year" ? say(language, "line.planInterval", { name: plan, interval: say(language, `interval.${interval}`) })
            : say(language, "line.plan", { name: plan });
        return seats ? say(language, "line.withSeats", { line: text, seats }) : text;
    }
    if (kind === "change" && seats) return say(language, "line.changeSeats", { name: name ?? say(language, "line.planNoName"), seats });
    if (kind === "change") return name ? say(language, "line.change", { name }) : say(language, "line.changeNoName");
    if (kind === "credits") return credits ? say(language, "line.credits", { credits: formatNumber(credits, language) }) : say(language, "line.creditsNoCount");
    return say(language, "line.payment");
}

function lineOf(language: ReceiptLanguage, what: ReceiptLineKind, amount: number, quantity: number = 1): ReceiptLine {
    return { description: receiptLineText(language, what), quantity, amount, what };
}

/** The year of [date] in [timeZone] (the year of the number). */
function yearIn(date: Date, timeZone: string): number {
    return Number(new Intl.DateTimeFormat("en", { year: "numeric", timeZone }).format(date));
}

/** "<PREFIX><YEAR>-<6 digits>" */
export function receiptNumber(prefix: string, year: number, sequence: number): string {
    return `${prefix}${year}-${String(sequence).padStart(6, "0")}`;
}

/** A snapshot of the billing details (and the name of the buyer) as a party. */
function buyerOf(details: BillingDetails | null, fallbackName: string | null, fallbackEmail: string | null): ReceiptParty {
    const address = [details?.address_line1, details?.address_line2,
        [details?.postal_code, details?.city].filter(Boolean).join(" "), [details?.state, details?.country].filter(Boolean).join(", ")]
        .map(line => String(line ?? "").trim()).filter(line => line !== "");
    return {
        name: details?.legal_name || fallbackName, tax_id: details?.tax_id ?? null, address,
        email: details?.email || fallbackEmail,
    };
}

/** The seller from PAYMENTS.RECEIPTS.SELLER (the legal name defaults to COMPANY.NAME). */
export function sellerOfConfig(): ReceiptParty {
    const config = ConfigManager.getInstance().getConfig();
    const seller = config.PAYMENTS.RECEIPTS.SELLER;
    return {
        name: seller.LEGAL_NAME || config.COMPANY?.NAME || null, tax_id: seller.TAX_ID || null,
        address: seller.ADDRESS ? seller.ADDRESS.split(/\r?\n/).map(line => line.trim()).filter(line => line !== "") : [],
        email: seller.EMAIL || null,
    };
}

export class ReceiptService {

    private async manager(): Promise<EntityManager> {
        return (await Database.getInstance()).manager;
    }

    /**
     * Takes the next number (the counter row of the prefix and year is locked until the transaction ends). It uses only locking
     * statements, so call it BEFORE the transaction reads anything with a plain SELECT: with the snapshot isolation of MariaDB 11.6+ a
     * transaction whose read view started before another one changed the counter fails (error 1020) instead of waiting.
     */
    async reserveNumber(manager: EntityManager, now: Date = new Date()): Promise<ReservedReceiptNumber> {
        const config = ConfigManager.getInstance().getConfig();
        const prefix = config.PAYMENTS.RECEIPTS.PREFIX;
        const year = yearIn(now, config.PLANS.TIMEZONE);
        await manager.query("INSERT INTO receipt_counters (prefix, year, last_number) VALUES (?, ?, 0) ON DUPLICATE KEY UPDATE last_number = last_number", [prefix, year]);
        await manager.query("UPDATE receipt_counters SET last_number = last_number + 1 WHERE prefix = ? AND year = ?", [prefix, year]);
        const [counter] = await manager.query("SELECT last_number FROM receipt_counters WHERE prefix = ? AND year = ? FOR UPDATE", [prefix, year]);
        const sequence = Number(counter.last_number);
        return { prefix, year, sequence, number: receiptNumber(prefix, year, sequence) };
    }

    /** Gives a reserved number back (the receipt was not needed after all): the counter row is still locked by this transaction, so nobody took the next one. */
    async releaseNumber(manager: EntityManager, reserved: ReservedReceiptNumber): Promise<void> {
        await manager.query("UPDATE receipt_counters SET last_number = last_number - 1 WHERE prefix = ? AND year = ? AND last_number = ?", [reserved.prefix, reserved.year, reserved.sequence]);
    }

    /**
     * Issues the receipt of [payment] (which just succeeded) inside [manager], the transaction of the payment. Idempotent: a payment
     * that has a receipt gets no second one. A payment that charged nothing gets none. Publishes receipt.issued after the commit.
     * [reserved] is a number taken earlier with reserveNumber() (see there); without it the number is taken now.
     */
    async issueFor(payment: Payment, manager: EntityManager, events: PendingEvents, context: EventContext = systemContext(),
                   reserved: ReservedReceiptNumber | null = null): Promise<Receipt | null> {
        const now = new Date();
        const needed = Number(payment.amount) > 0;
        const taken = needed ? (reserved ?? await this.reserveNumber(manager, now)) : reserved;
        const existing = needed ? await manager.findOne(Receipt, { where: { payment_id: payment.id } }) : null;
        if (!needed || existing) {
            if (taken) await this.releaseNumber(manager, taken);
            return existing;
        }
        const { number } = taken as ReservedReceiptNumber;

        const snapshot = await this.snapshotOf(payment, manager, number, now);
        const receipt = await manager.save(Receipt, Object.assign(new Receipt(), {
            number, payment_id: payment.id, owner_id: payment.organization_id ?? payment.user_id, organization_id: payment.organization_id ?? null,
            user_id: payment.user_id, currency: payment.currency, total: Number(payment.amount), language: snapshot.language,
            snapshot: JSON.stringify(snapshot), issued_at: now,
        }));
        events.add("receipt.issued", {
            receiptId: receipt.id, number, paymentId: payment.id, ownerId: receipt.owner_id, organizationId: receipt.organization_id, userId: payment.user_id,
            total: Number(payment.amount), currency: payment.currency, language: snapshot.language, context,
        });
        return receipt;
    }
    /** The JSON the receipt keeps, taken from what is true now. */
    private async snapshotOf(payment: Payment, manager: EntityManager, number: string, issuedAt: Date): Promise<ReceiptSnapshot> {
        const user = (await manager.query("SELECT first_name, last_name, email, language FROM users WHERE id = ? LIMIT 1", [payment.user_id]))[0] ?? {};
        const language: ReceiptLanguage = await languageOfUser(payment.user_id, manager);
        const ownerId = payment.organization_id ?? payment.user_id;
        const details = await manager.findOne(BillingDetails, { where: { owner_id: ownerId } });
        let buyerName = [user.first_name, user.last_name].filter(Boolean).join(" ").trim() || null;
        if (payment.organization_id) {
            const organization = (await manager.query("SELECT name FROM organizations WHERE id = ? LIMIT 1", [payment.organization_id]).catch(() => []))[0];
            buyerName = organization?.name ?? buyerName;
        }

        const metadata = parseMetadata(payment.metadata);
        // The name of the plan in the language of the receipt, as it is now: the receipt keeps it
        const [planName, originalName] = [await planNameOf(payment.plan_code, language), await planNameOf(payment.plan_code, null)];
        const named = { name: planName, ...(originalName !== null && originalName !== planName ? { originalName } : {}) };
        const price = (await getPrice(payment.price_id)) ?? null;
        const total = Number(payment.amount);
        const discount = Number(payment.discount_amount ?? 0);
        const count = chargedSeats(price, payment.quantity);
        // The payment was applied just before, in this transaction: the change it paid says what it bought
        const change = payment.purpose === "change" ? await manager.findOne(SubscriptionChange, { where: { payment_id: payment.id } }) : null;
        const seats = price && count !== null ? { seats: { count, unitAmount: price.amount, currency: price.currency } } : {};
        let line: ReceiptLine;
        if ((payment.purpose === "subscription" || payment.purpose === "renewal") && planName !== null && price) {
            line = lineOf(language, { kind: "plan", ...named, interval: price.interval ?? null, credits: null, ...seats }, periodTotal(price, payment.quantity), count ?? 1);
        } else if (change?.added_seats_until && change.status === "applied" && price) {
            // More seats on the same price: the line says the ones that were added and until when this payment pays them
            const added = { count: Number(change.to_quantity) - Number(change.from_quantity), unitAmount: price.amount, currency: price.currency };
            line = lineOf(language, { kind: "change", ...named, interval: null, credits: null, seats: added,
                                      seatsUntil: new Date(change.added_seats_until).toISOString() }, total + discount);
        } else if (payment.purpose === "change" && !change?.added_seats_until) {
            // The charge of a change is prorated: the seats are said in its text, and the line is one amount (not seats x price)
            line = lineOf(language, { kind: "change", ...named, interval: null, credits: null, ...seats }, total + discount);
        } else if (payment.purpose === "credit_pack" || payment.purpose === "credit_overage") {
            line = lineOf(language, { kind: "credits", name: null, interval: null, credits: Number(metadata.credits) || null }, total + discount);
        } else {
            // Also seats paid too late: nothing was added and the money is a credit (SubscriptionService.applyPaidSeats)
            line = lineOf(language, { kind: "other", name: null, interval: null, credits: null }, total + discount);
        }
        // What the list price does not explain (the credit of the days not used) is shown as a credit
        const credit = Math.max(0, line.amount - discount - total);
        const stored = metadata.payment_method;
        const method = stored?.last4 ? { brand: stored.brand ?? null, last4: String(stored.last4), type: "card" as const }
            : stored?.type === "wallet" ? { brand: stored.brand ?? null, last4: null, type: "wallet" as const } : null;
        return {
            version: 1, number, issued_at: issuedAt.toISOString(), language, currency: payment.currency,
            seller: sellerOfConfig(), buyer: buyerOf(details, buyerName, user.email ?? null),
            lines: [line], discount, credit_applied: credit, total,
            payment: { id: payment.id, reference: payment.reference, provider: payment.provider, provider_payment_id: payment.provider_payment_id ?? null, method },
        };
    }

    //*************************************** */
    //   Read
    //*************************************** */

    /** The receipt [id] of [ownerId] (null when it is another owner's). */
    async findOf(ownerId: string, id: number): Promise<Receipt | null> {
        return (await this.manager()).findOne(Receipt, { where: { id, owner_id: ownerId } });
    }

    async find(id: number): Promise<Receipt | null> {
        return (await this.manager()).findOne(Receipt, { where: { id } });
    }

    /** The receipt of a payment, if it has one. */
    async ofPayment(paymentId: number): Promise<Receipt | null> {
        return (await this.manager()).findOne(Receipt, { where: { payment_id: paymentId } });
    }

    /** The receipts of an owner, the newest first. */
    async listOf(ownerId: string, page: number, size: number): Promise<{ rows: Receipt[]; total: number }> {
        const [rows, total] = await (await this.manager()).findAndCount(Receipt, {
            where: { owner_id: ownerId }, order: { issued_at: "DESC", id: "DESC" }, skip: (page - 1) * size, take: size,
        });
        return { rows, total };
    }

    /** What was refunded of each payment (succeeded refunds), by payment id. */
    async refundedTotals(paymentIds: number[]): Promise<Map<number, number>> {
        if (paymentIds.length === 0) return new Map();
        const rows: Array<{ payment_id: number; total: string | number }> = await (await this.manager()).query(
            "SELECT payment_id, SUM(amount) AS total FROM refunds WHERE payment_id IN (?) AND status = 'succeeded' GROUP BY payment_id", [paymentIds]);
        return new Map(rows.map(row => [Number(row.payment_id), Number(row.total)]));
    }

    /** The receipt with the refunds that were made to its payment after it was issued (they show as notes). */
    async renderOf(receipt: Receipt): Promise<ReceiptView> {
        const snapshot = JSON.parse(receipt.snapshot) as ReceiptSnapshot;
        const refunds: Array<{ amount: string | number; created_date: Date }> = await (await this.manager()).query(
            "SELECT amount, created_date FROM refunds WHERE payment_id = ? AND status = 'succeeded' ORDER BY id ASC", [receipt.payment_id]);
        const notes = refunds.map(refund => ({ amount: Number(refund.amount), date: new Date(refund.created_date).toISOString() }));
        return { ...snapshot, id: receipt.id, refunds: notes, refunded_total: notes.reduce((sum, note) => sum + note.amount, 0) };
    }
}
