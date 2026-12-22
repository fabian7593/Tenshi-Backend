import { currencyDecimals } from "tenshi/payments/Money";
import { Language } from "tenshi/i18n/Languages";

/*
    Dates, amounts and numbers as a person reads them in its language (Intl, the same data browsers use). An amount always keeps its
    currency and its decimals; only the format changes: 700 USD is "$7.00" in English, "USD 7.00" in Latin American Spanish,
    "US$ 7,00" in Brazilian Portuguese and "US$7.00" in Chinese. The API keeps its own stable format ("7.00 USD", formatAmount).
*/

/** The locale of the dates and numbers of each language (es is neutral Latin American Spanish: "1,234.50" with a point). */
const INTL_LOCALES: Readonly<Record<Language, string>> = Object.freeze({
    en: "en-US", es: "es-419", "pt-BR": "pt-BR", "zh-CN": "zh-CN", ja: "ja-JP",
});

/** The locale of [language], for what needs its own format. */
export function localeOf(language: Language): string {
    return INTL_LOCALES[language];
}

/** A date written in full in [language] ("December 9, 2026", "9 de diciembre de 2026", "2026年12月9日"), in [timeZone]. */
export function formatDate(date: Date | string, language: Language, timeZone: string): string {
    return new Intl.DateTimeFormat(INTL_LOCALES[language], { dateStyle: "long", timeZone }).format(new Date(date));
}

/**
 * An amount in minor units (cents) with its currency, as [language] writes it. [display] "code" writes the code instead of the sign
 * ("KRW 5,000" and not "₩5,000"), for what cannot draw every sign.
 */
export function formatMoney(amount: number, currency: string, language: Language, display: "symbol" | "code" = "symbol"): string {
    const decimals = currencyDecimals(currency);
    return new Intl.NumberFormat(INTL_LOCALES[language], {
        style: "currency", currency, currencyDisplay: display, minimumFractionDigits: decimals, maximumFractionDigits: decimals,
    }).format(amount / 10 ** decimals);
}

/** A number with the separators of [language]. */
export function formatNumber(value: number, language: Language): string {
    return new Intl.NumberFormat(INTL_LOCALES[language]).format(value);
}

/** A percent, 80 = "80 %", the way [language] writes it. */
export function formatPercent(value: number, language: Language): string {
    return new Intl.NumberFormat(INTL_LOCALES[language], { style: "percent", maximumFractionDigits: 0 }).format(value / 100);
}
