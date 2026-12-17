import { DataSource } from "typeorm";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { isolatedNamespace } from "tenshi/cache/CacheFactory";
import { ICacheStore } from "tenshi/cache/ICacheStore";
import { SUPPORTED_LANGUAGES, isSupportedLanguage } from "tenshi/i18n/Languages";
import { TranslatedField, Translations, parseTranslations, storedTranslations } from "tenshi/i18n/Translations";

/*
    Phase 2.1p.2: the price in credits of ANY action of the application, not only the AI (Clay, Apollo and Midjourney charge
    credits per action). Three steps:

      1. Declare the action in the code, at the top level of a file your module imports (its routes file), so it exists before
         the start seeds the table:
             declareCreditAction({ code: "product_description", credits: 5, name: "Write a product description",
                                   description: "The AI writes the text of one product",
                                   translations: { es: { name: "Escribir la descripción de un producto", description: "La IA escribe el texto de un producto" } } });
      2. Charge it on a route: the middleware spendCredits("product_description") (tenshi/credits/SpendCredits.ts), or
         .spendCredits("product_description") of RequestHandlerBuilder. An action that calls the AI also says
         free: coveredByAction(res) in the call, so the customer does not pay its tokens on top of the price.
      3. The platform edits the price, the texts and whether it is active (PUT /credit_action_price/edit); GET /me/credits/prices
         shows the active ones to the person ("This action costs 5 credits"), in its language when there is a translation.

    The start writes each declared action into credit_action_prices ONCE (INSERT IGNORE): a row that exists is never overwritten,
    because the platform may have changed its price. The price in use is read through a cache that follows the version stamp
    "cache:credit_action_prices" (like the plans): an edit bumps it, so every process reads the new price at once (this one) or
    within CACHE.STAMP_CHECK_SECONDS (the others).
*/

/** What the code declares for an action. */
export interface CreditActionDeclaration {
    /** The code of the action ("product_description"): lower case letters, digits, "_", "." or "-"; it never changes */
    code: string;
    /** What one run costs by default (the platform may change it) */
    credits: number;
    /** What the screens show ("Write a product description") */
    name: string;
    description?: string | null;
    /** The name and the description in other languages (tenshi/i18n/Translations.ts) */
    translations?: Translations;
}

/** The price of an action as the charge reads it (the row of the table). */
export interface CreditActionPriceRow {
    code: string;
    name: string;
    description: string | null;
    translations: Translations;
    credits: number;
    active: boolean;
}

/** The texts of an action that can be translated, with how long each one may be. */
export const CREDIT_ACTION_TEXTS = { name: 150, description: 500 } as const;

const CODE = /^[a-z][a-z0-9_.-]{0,99}$/;
const declared = new Map<string, CreditActionDeclaration>();

/** Declares the action [action] (see the top). Declaring the same code again replaces the declaration (never the row of the platform). */
export function declareCreditAction(action: CreditActionDeclaration): CreditActionDeclaration {
    if (!CODE.test(String(action.code))) {
        throw new Error(`declareCreditAction: "${String(action.code).slice(0, 100)}" is not a valid code (lower case letters, digits, "_", "." or "-", at most 100)`);
    }
    if (!Number.isSafeInteger(action.credits) || action.credits < 0) throw new Error(`declareCreditAction(${action.code}): credits must be a whole number, 0 or more`);
    const name = String(action.name ?? "").trim();
    if (name === "" || name.length > 150) throw new Error(`declareCreditAction(${action.code}): name is required (at most 150 characters)`);
    for (const [language, texts] of Object.entries(action.translations ?? {})) {
        if (!isSupportedLanguage(language)) throw new Error(`declareCreditAction(${action.code}): translations.${language} is not a language Tenshi has (${SUPPORTED_LANGUAGES.join(", ")})`);
        for (const [field, max] of Object.entries(CREDIT_ACTION_TEXTS) as Array<[TranslatedField, number]>) {
            if ((texts?.[field]?.length ?? 0) > max) throw new Error(`declareCreditAction(${action.code}): translations.${language}.${field} is too long (at most ${max} characters)`);
        }
    }
    const clean = { code: action.code, credits: action.credits, name, description: action.description ? String(action.description).slice(0, 500) : null,
                    translations: parseTranslations(action.translations) };
    declared.set(action.code, clean);
    return clean;
}

/** The actions the code declared, by code. */
export function declaredCreditActions(): CreditActionDeclaration[] {
    return [...declared.values()].sort((a, b) => a.code.localeCompare(b.code));
}

/** Whether the code still declares [code] (a row whose action left the code stays, and the platform sees it). */
export function isDeclaredCreditAction(code: string): boolean {
    return declared.has(code);
}

/** Tests only: forgets a declaration. */
export function forgetCreditActionForTests(code: string): void {
    declared.delete(code);
}

/** Adds the declared actions that have no row (the module credits seeds them at every start; nothing that exists changes). */
export async function seedCreditActions(dataSource: DataSource): Promise<number> {
    let added = 0;
    for (const action of declaredCreditActions()) {
        const translations = storedTranslations(action.translations ?? {});
        const result: any = await dataSource.query(
            "INSERT IGNORE INTO credit_action_prices (code, name, description, translations, credits, is_active) VALUES (?, ?, ?, ?, ?, 1)",
            [action.code, action.name, action.description ?? null, translations === null ? null : JSON.stringify(translations), action.credits]);
        added += Number(result?.affectedRows ?? 0);
    }
    if (added > 0) await creditActionPrices().invalidate();
    return added;
}

/** Reads every row of credit_action_prices. */
async function databasePrices(): Promise<CreditActionPriceRow[]> {
    const dataSource = await Database.getInstance();
    const rows: any[] = await dataSource.query("SELECT code, name, description, translations, credits, is_active FROM credit_action_prices ORDER BY code");
    return rows.map(row => ({ code: String(row.code), name: String(row.name), description: row.description ?? null, translations: parseTranslations(row.translations),
                              credits: Number(row.credits), active: Number(row.is_active) === 1 }));
}

/** The prices in use, cached until the stamp "cache:credit_action_prices" moves. */
export class CreditActionPrices {
    constructor(private readonly load: () => Promise<CreditActionPriceRow[]> = databasePrices,
                private readonly cache: ICacheStore = isolatedNamespace("credit_action_prices", { stamp: "cache:credit_action_prices" })) {}

    /** Every price (read again only when the stamp moved). */
    all(): Promise<CreditActionPriceRow[]> {
        return this.cache.wrap("all", 0, () => this.load());
    }

    /** The price of [code], or null when it has no row. */
    async of(code: string): Promise<CreditActionPriceRow | null> {
        return (await this.all()).find(row => row.code === code) ?? null;
    }

    /** Forgets what was read in this process (call it after a change, after the stamp was bumped). */
    invalidate(): Promise<void> {
        return this.cache.invalidateLocal();
    }
}

let prices: CreditActionPrices | null = null;

/** The prices of the application (created on first use: importing this file never opens the database). */
export function creditActionPrices(): CreditActionPrices {
    if (prices === null) prices = new CreditActionPrices();
    return prices;
}

/**
 * What a run of [code] costs now: its row, or (no row yet: the seed did not run) its declaration. null when the code never declared it.
 * An action the platform turned off costs nothing (it is free).
 */
export async function priceOfAction(code: string): Promise<CreditActionPriceRow | null> {
    const row = await creditActionPrices().of(code);
    if (row !== null) return row;
    const declaration = declared.get(code);
    return declaration ? { code, name: declaration.name, description: declaration.description ?? null, translations: declaration.translations ?? {},
                           credits: declaration.credits, active: true } : null;
}
