import { Database } from "tenshi/persistance/TypeORMConnection";
import { BillingDetails } from "tenshi/entity/BillingDetails";
import { BillingOwner } from "tenshi/billing/BillingOwner";
import { eventBus } from "tenshi/events/EventBus";
import { EventContext } from "tenshi/events/TenshiEvents";
import { systemContext } from "tenshi/events/EventContext";
import { RuleError } from "@TenshiJS/errors/RuleError";
import { FieldError, fieldError } from "@TenshiJS/errors/FieldErrors";

/*
    The billing details of an owner: the legal name, tax id, address and email that go on its receipts (as the buyer).
    One row per billing owner (the organization in multi-tenant mode, the user in single mode), every field optional.

        billingDetails.get(owner)                      the saved fields (all null when nothing was saved)
        billingDetails.update(owner, body, context)    a partial update: a field that is not in the body keeps its value,
                                                       "" or null clears it; texts are trimmed

    A receipt takes a copy of these fields when it is issued (tenshi/payments/Receipts.ts), so changing them never changes a
    receipt that exists.
*/

/** Why the billing details were refused: the fields carry the stable codes (data.errors). */
export class BillingDetailsError extends RuleError<"invalid_request"> {}

/** The fields of the billing details, in the order they are shown. */
export const BILLING_DETAILS_FIELDS = ["legal_name", "tax_id", "address_line1", "address_line2", "city", "state", "postal_code", "country", "email"] as const;
export type BillingDetailsField = typeof BILLING_DETAILS_FIELDS[number];

/** What GET and PUT /me/billing_details answer. */
export type BillingDetailsData = Record<BillingDetailsField, string | null> & { updated_date: string | null };

/** The longest each field may be (the length of its column). */
const MAX_LENGTH: Record<BillingDetailsField, number> = {
    legal_name: 200, tax_id: 60, address_line1: 200, address_line2: 200, city: 100, state: 100, postal_code: 30, country: 2, email: 255,
};

/** ISO 3166-1 alpha-2 codes (the country of a billing address is one of them, upper case). */
export const COUNTRY_CODES: ReadonlySet<string> = new Set((
    "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM " +
    "CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY " +
    "HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF " +
    "MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE " +
    "RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ " +
    "VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW").split(" "));

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The fields of [body] that are being set, cleaned: { values } (a text, or null to clear) and the problems. Only the nine fields
 * count; anything else in the body is ignored. A field of another type than text is invalid.
 */
export function parseBillingDetails(body: unknown): { values: Partial<Record<BillingDetailsField, string | null>>; errors: FieldError[] } {
    const values: Partial<Record<BillingDetailsField, string | null>> = {};
    const errors: FieldError[] = [];
    const source = body !== null && typeof body === "object" ? body as Record<string, unknown> : {};
    for (const field of BILLING_DETAILS_FIELDS) {
        if (!(field in source)) continue;
        const raw = source[field];
        if (raw === null) { values[field] = null; continue; }
        if (typeof raw !== "string") { errors.push(fieldError(field, "invalid")); continue; }
        const text = raw.trim();
        if (text === "") { values[field] = null; continue; }
        if (field === "country") {
            const code = text.toUpperCase();
            if (!COUNTRY_CODES.has(code)) errors.push(fieldError(field, "invalid"));
            else values[field] = code;
            continue;
        }
        if (field === "email" && !EMAIL_PATTERN.test(text)) { errors.push(fieldError(field, "format")); continue; }
        if (text.length > MAX_LENGTH[field]) { errors.push(fieldError(field, "too_long", { max: MAX_LENGTH[field] })); continue; }
        values[field] = field === "email" ? text.toLowerCase() : text;
    }
    return { values, errors };
}

/** The saved row as the API shows it. */
export function billingDetailsToData(row: BillingDetails | null): BillingDetailsData {
    const data: Record<string, string | null> = {};
    for (const field of BILLING_DETAILS_FIELDS) data[field] = row?.[field] ?? null;
    data.updated_date = row ? new Date(row.updated_date).toISOString() : null;
    return data as BillingDetailsData;
}

export class BillingDetailsService {

    private async manager() {
        return (await Database.getInstance()).manager;
    }

    /** The row of [ownerId], or null. */
    async find(ownerId: string): Promise<BillingDetails | null> {
        return (await this.manager()).findOne(BillingDetails, { where: { owner_id: ownerId } });
    }

    async get(owner: BillingOwner): Promise<BillingDetailsData> {
        return billingDetailsToData(await this.find(owner.ownerId));
    }

    /** A partial update of [owner]'s details (see the top). Audited as billing_details.updated with the names of the fields. */
    async update(owner: BillingOwner, body: unknown, context: EventContext = systemContext()): Promise<BillingDetailsData> {
        const { values, errors } = parseBillingDetails(body);
        if (errors.length > 0) throw new BillingDetailsError("invalid_request", "The billing details have invalid fields").withFields(...errors);
        const manager = await this.manager();
        const current = await this.find(owner.ownerId);
        const changed = BILLING_DETAILS_FIELDS.filter(field => field in values && (current?.[field] ?? null) !== values[field]);
        const row = Object.assign(current ?? new BillingDetails(), values, { owner_id: owner.ownerId, organization_id: owner.tenantId, updated_by: owner.userId });
        try {
            await manager.save(BillingDetails, row);
        } catch (error) {
            // Two first saves at the same moment: the second one updates the row of the first
            if ((error as { code?: string }).code !== "ER_DUP_ENTRY") throw error;
            const raced = await this.find(owner.ownerId);
            await manager.save(BillingDetails, Object.assign(raced ?? new BillingDetails(), values, { updated_by: owner.userId }));
        }
        if (changed.length > 0) {
            await eventBus.publish("billing_details.updated", { ownerId: owner.ownerId, organizationId: owner.tenantId, userId: owner.userId, fields: [...changed], context });
        }
        return billingDetailsToData(await this.find(owner.ownerId));
    }
}
