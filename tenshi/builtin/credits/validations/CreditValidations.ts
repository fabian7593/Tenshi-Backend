import { Request } from "express";
import { CreditError } from "@TenshiJS/credits/CreditErrors";
import type { AutoPayChoice } from "@TenshiJS/credits/AutoPay";
import type { AutoPayMode } from "@TenshiJS/entity/CreditAutoPay";
import { CreditOwner, organizationOwner, userOwner } from "@TenshiJS/credits/CreditOwner";
import { CREDIT_ACTION_TEXTS } from "@TenshiJS/credits/CreditActions";
import { TranslatedField, TranslationsChange, translationsChange, translationsMessage } from "@TenshiJS/i18n/Translations";
import { isMinorAmount, sentCurrency } from "@TenshiJS/payments/Money";
import { fieldError } from "@TenshiJS/errors/FieldErrors";

/*
    The bodies of the routes of the credits, checked field by field: a wrong field is a
    CreditError "invalid" (400) whose message says which field and what it must be.
*/

/** The texts of a pack that can be translated, with how long each one may be (the ones of an action are CREDIT_ACTION_TEXTS). */
export const CREDIT_PACK_TEXTS = { name: 150 } as const;

/** What POST /credit_pack/add and PUT /credit_pack/edit may set. */
export interface PackInput {
    name?: string;
    /** What changes in the name in other languages (undefined: nothing) */
    translations?: TranslationsChange;
    credits?: number;
    price?: number;
    currency?: string;
    is_active?: boolean;
    sort_order?: number;
}

/** What POST /ai_credit_rate/add and PUT /ai_credit_rate/edit may set. */
export interface RateInput {
    provider?: string;
    model?: string;
    input_per_million?: number;
    output_per_million?: number;
    cached_input_per_million?: number | null;
}

const isText = (max: number) => (value: unknown) => typeof value === "string" && value.trim() !== "" && value.length <= max;
const isPositive = (value: unknown) => isMinorAmount(value) && value > 0;
const isWhole = (value: unknown) => isMinorAmount(value);

/** [name] of [source]: undefined when it is missing and not [required]; CreditError "invalid" when it is wrong. */
function field<T>(source: Record<string, unknown>, name: string, valid: (value: unknown) => boolean, what: string, required: boolean): T | undefined {
    const value = source[name];
    if (value === undefined && !required) return undefined;
    if (!valid(value)) throw new CreditError("invalid", `${name} must be ${what}`);
    return value as T;
}

/** The translations of [source] (undefined: not sent); CreditError "invalid" with one code per wrong field. */
function translationsOf(source: Record<string, unknown>, limits: Partial<Record<TranslatedField, number>>): TranslationsChange | undefined {
    const { change, errors } = translationsChange(source.translations, limits);
    if (errors.length > 0) throw new CreditError("invalid", translationsMessage(limits)).withFields(...errors);
    return change;
}

/** The fields that were sent (the ones left undefined are not changed). */
function sent<T extends object>(input: T): T {
    return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as T;
}

/** A body that is an object, or {} (a missing body is checked field by field). */
function bodyOf(body: unknown): Record<string, unknown> {
    return body !== null && typeof body === "object" ? body as Record<string, unknown> : {};
}

/**
 * The body of a pack. Creating: name, credits and price (minor units) are required; currency may be left out (a pack is always in the
 * currency of the project).
 * Editing: name, translations, is_active and sort_order only; what was sold (credits, price, currency) never
 * changes (in_use: deactivate the pack and create another one).
 */
export function parsePackBody(body: unknown, creating: boolean): PackInput {
    const source = bodyOf(body);
    if (!creating && ["credits", "price", "currency"].some(name => source[name] !== undefined)) {
        throw new CreditError("in_use", "The credits, the price and the currency of a pack never change (it may be sold already): " +
            "deactivate it (is_active false) and create another one");
    }
    return sent<PackInput>({
        name: field(source, "name", isText(CREDIT_PACK_TEXTS.name), "a text of 1 to 150 characters", creating),
        translations: translationsOf(source, CREDIT_PACK_TEXTS),
        credits: field(source, "credits", isPositive, "a positive whole number", creating),
        price: field(source, "price", isPositive, "a positive whole number of minor units (700 = 7.00)", creating),
        currency: creating ? sentCurrency(source.currency, (code, message, params) => new CreditError("invalid", message).withFields(fieldError("currency", code, params))) : undefined,
        is_active: field(source, "is_active", (value) => typeof value === "boolean", "true or false", false),
        sort_order: field(source, "sort_order", Number.isInteger, "a whole number", false),
    });
}

/**
 * The body of a rate (credits per million tokens). Creating: provider and model ("*" = any) and
 * the input and output rates are required. Editing: the rates only (provider and model never change).
 */
export function parseRateBody(body: unknown, creating: boolean): RateInput {
    const source = bodyOf(body);
    if (!creating && (source.provider !== undefined || source.model !== undefined)) {
        throw new CreditError("invalid", "The provider and the model of a rate never change: delete it and create another one");
    }
    return sent<RateInput>({
        provider: field(source, "provider", isText(50), "a text of 1 to 50 characters (\"*\" = any provider)", creating),
        model: field(source, "model", isText(150), "a text of 1 to 150 characters (\"*\" = any model)", creating),
        input_per_million: field(source, "input_per_million", isWhole, "a whole number of credits (0 or more)", creating),
        output_per_million: field(source, "output_per_million", isWhole, "a whole number of credits (0 or more)", creating),
        cached_input_per_million: field(source, "cached_input_per_million", (value) => value === null || isWhole(value),
            "a whole number of credits, or null (cached input costs as input)", false),
    });
}

/** What PUT /credit_action_price/edit may set (2.1p.2; the code of the action never changes). */
export interface ActionPriceInput {
    credits?: number;
    name?: string;
    description?: string | null;
    /** What changes in the texts of the other languages (undefined: nothing) */
    translations?: TranslationsChange;
    is_active?: boolean;
}

/**
 * The body of the price of an action: credits (0 or more), name, description (or null), translations and is_active. The code never
 * changes: it is the one the code charges (spendCredits). At least one field.
 */
export function parseActionPriceBody(body: unknown): ActionPriceInput {
    const source = bodyOf(body);
    if (source.code !== undefined) throw new CreditError("invalid", "The code of an action never changes: it is the one the code charges (spendCredits)");
    const input = sent<ActionPriceInput>({
        credits: field(source, "credits", isWhole, "a whole number of credits (0 or more; 0 = free)", false),
        name: field(source, "name", isText(CREDIT_ACTION_TEXTS.name), "a text of 1 to 150 characters", false),
        description: field(source, "description", (value) => value === null || (typeof value === "string" && value.length <= CREDIT_ACTION_TEXTS.description), "a text of at most 500 characters, or null", false),
        translations: translationsOf(source, CREDIT_ACTION_TEXTS),
        is_active: field(source, "is_active", (value) => typeof value === "boolean", "true or false (false = the action is free)", false),
    });
    if (Object.keys(input).length === 0) throw new CreditError("invalid", "Send at least one of credits, name, description, translations or is_active");
    if (typeof input.name === "string") input.name = input.name.trim();
    return input;
}

/** POST /credits/wallets/:ownerType/:ownerId/adjust { amount, reason }: amount is not 0 (negative takes credits). */
export function parseAdjustBody(body: unknown): { amount: number; reason: string } {
    const source = bodyOf(body);
    return {
        amount: field<number>(source, "amount", (value) => Number.isSafeInteger(value) && value !== 0, "a whole number other than 0 (negative takes credits)", true) as number,
        reason: field<string>(source, "reason", isText(250), "a text of 1 to 250 characters (why: it is written in the ledger and the audit)", true) as string,
    };
}

/**
 * 3.1.3: PUT /me/credits/auto-pay { mode, pack_id, threshold?, max_per_month?, overage_limit? }. The ranges that
 * depend on the platform and the plan (max_per_month, overage_limit) are checked by AutoPayService.choose.
 */
export function parseAutoPayBody(body: unknown): AutoPayChoice {
    const source = bodyOf(body);
    const mode = field<string>(source, "mode", (value) => value === "top_up" || value === "overage", "top_up (buy a pack when the credits are low) or overage (use now, pay later)", true) as AutoPayMode;
    const whole = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
    const packId = field<number>(source, "pack_id", (value) => Number.isSafeInteger(value) && (value as number) > 0, "the id of a pack on sale (GET /me/credits/packs)", true) as number;
    const threshold = field<number>(source, "threshold", whole, "a whole number of credits (it buys when the available credits go below it)", mode === "top_up");
    const maxPerMonth = field<number>(source, "max_per_month", whole, "a whole number (the most purchases a month)", mode === "top_up");
    const overageLimit = field<number>(source, "overage_limit", whole, "a whole number of credits (the most used and paid later)", mode === "overage");
    return { mode, packId, threshold: Number(threshold ?? 0), maxPerMonth: Number(maxPerMonth ?? 0), overageLimit: Number(overageLimit ?? 0) };
}

/** The ?id= of an admin route, a positive whole number. */
export function rowIdOf(req: Request): number {
    const id = Number(req.query.id);
    if (!Number.isSafeInteger(id) || id <= 0) throw new CreditError("invalid", "id must be the id of the row (?id=)");
    return id;
}

/** The owner of /credits/wallets/:ownerType/:ownerId (an admin route). */
export function walletOwnerOf(req: Request): CreditOwner {
    const id = String(req.params.ownerId ?? "");
    if (!isText(100)(id)) throw new CreditError("invalid", "ownerId must be the id of a user or of an organization");
    switch (String(req.params.ownerType ?? "")) {
        case "user": return userOwner(id);
        case "organization": return organizationOwner(id);
        default: throw new CreditError("invalid", 'ownerType must be "user" or "organization"');
    }
}
