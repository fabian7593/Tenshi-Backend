import ConfigManager from "tenshi/config/ConfigManager";
import { PaymentError } from "tenshi/payments/PaymentErrors";

/*
    Amounts are integers in the minor unit of the currency (cents): 700 USD = US$7.00. Never decimal
    numbers: 0.1 + 0.2 is not 0.3 in floating point, and money must add up exactly.

    Some providers want decimal texts ("7.00": PayPal, Tilopay): toDecimalString converts with the
    number of decimals of each currency (ISO 4217): most have 2, some 0 (JPY, CLP...), some 3 (BHD...).
*/

/** Currencies without decimals (ISO 4217 exponent 0). */
export const ZERO_DECIMAL: ReadonlySet<string> = new Set(["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "UYI", "VND", "VUV", "XAF", "XOF", "XPF"]);
/** Currencies with three decimals (ISO 4217 exponent 3). */
export const THREE_DECIMALS: ReadonlySet<string> = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);

/** Whether [currency] looks like an ISO 4217 code (three capital letters). */
export function isCurrencyCode(currency: unknown): currency is string {
    return typeof currency === "string" && /^[A-Z]{3}$/.test(currency);
}

/** Decimals of [currency]. */
export function currencyDecimals(currency: string): number {
    const code = String(currency).toUpperCase();
    if (ZERO_DECIMAL.has(code)) return 0;
    if (THREE_DECIMALS.has(code)) return 3;
    return 2;
}

/** Whether [amount] is a valid amount: a whole number of minor units, 0 or more, within the safe range. */
export function isMinorAmount(amount: unknown): amount is number {
    return typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0;
}

/** Throws PaymentError("invalid_amount") unless [amount] is a whole positive number of minor units. */
export function assertPositiveMinorAmount(amount: unknown, what: string = "The amount"): number {
    if (!isMinorAmount(amount) || amount <= 0) {
        throw new PaymentError("invalid_amount", `${what} must be a positive whole number of minor units (cents), for example 700 for 7.00`);
    }
    return amount;
}

/** 700, "USD" -> "7.00"; 1000, "JPY" -> "1000"; 1500, "BHD" -> "1.500". */
export function toDecimalString(amount: number, currency: string): string {
    const decimals = currencyDecimals(currency);
    const negative = amount < 0;
    const digits = String(Math.abs(Math.trunc(amount))).padStart(decimals + 1, "0");
    const whole = decimals === 0 ? digits : digits.slice(0, digits.length - decimals);
    const fraction = decimals === 0 ? "" : `.${digits.slice(digits.length - decimals)}`;
    return `${negative ? "-" : ""}${whole}${fraction}`;
}

/** "7.00", "USD" -> 700. Throws for a text that is not a plain decimal number with at most the currency's decimals. */
export function fromDecimalString(value: string, currency: string): number {
    const decimals = currencyDecimals(currency);
    const text = String(value ?? "").trim();
    const match = text.match(/^(\d+)(?:\.(\d+))?$/);
    if (!match || (match[2] ?? "").length > decimals) {
        throw new PaymentError("invalid_amount", `"${text.slice(0, 20)}" is not an amount of ${currency}`);
    }
    const fraction = (match[2] ?? "").padEnd(decimals, "0");
    return Number(match[1]) * Math.pow(10, decimals) + (decimals === 0 ? 0 : Number(fraction));
}

/** A text for people: "7.00 USD". */
export function formatAmount(amount: number, currency: string): string {
    return `${toDecimalString(amount, currency)} ${currency}`;
}

/** The one currency of the project (PAYMENTS.CURRENCY, read live): every plan price, pack of credits and amount coupon is in it. */
export function projectCurrency(): string {
    return ConfigManager.getInstance().getConfig().PAYMENTS.CURRENCY;
}

/** Why sentCurrency refused a currency: "format" (not a code of three letters) or "invalid" (another currency than the one of the project). */
export type CurrencyRefusal = (code: "format" | "invalid", message: string, params: { currency: string }) => Error;

/**
 * The currency of a plan price, a pack of credits or an amount coupon from a body. Not sent (or empty) is the currency of the project; a code
 * in any case is kept upper case. Another currency is refused with [refuse] (the error of the module), whose params say the one of the project.
 */
export function sentCurrency(value: unknown, refuse: CurrencyRefusal): string {
    const currency = projectCurrency();
    if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) return currency;
    const sent = typeof value === "string" ? value.trim().toUpperCase() : "";
    if (!isCurrencyCode(sent)) throw refuse("format", `currency must be ${currency}, the currency of the whole project (or leave it out)`, { currency });
    if (sent !== currency) {
        throw refuse("invalid", `currency must be ${currency}: the whole project charges in one currency (PAYMENTS.CURRENCY), so leave it out or send ${currency}`, { currency });
    }
    return sent;
}
