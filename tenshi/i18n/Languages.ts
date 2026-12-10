/*
    The languages Tenshi speaks to people (BCP 47 codes): the emails, the receipts (email and PDF), the notices of the system, the
    page of unsubscribe and the names and descriptions of the permissions. Everything else stays in English on purpose: the messages
    of the API (`info`, `message`, errors), the logs, the CLI and the texts of the configuration are for developers, and a front end
    translates by the stable codes (ADR 0022).

        SUPPORTED_LANGUAGES   the five languages Tenshi has texts for: en, es, pt-BR, zh-CN and ja
        resolveLanguage(x)    any form of a language tag ("pt_br", "zh-Hans", "ja-JP", "es-419") -> the supported code, or null
        languagesOfHeader(h)  the languages of an Accept-Language header, by preference (q values), resolved
        languageProblems(c)   what makes PREFERENCES.LANGUAGES or SERVER.DEFAULT_LANGUAGE impossible (checked at start)

    resolveLanguage never guesses another script: Traditional Chinese (zh-TW, zh-HK, zh-MO, zh-Hant) is not Simplified Chinese, so
    it answers null and the person gets the default language. European Portuguese (pt-PT) is the same script and reads Brazilian
    Portuguese well, so it is pt-BR; any Spanish is the neutral Latin American Spanish of Tenshi (es).
*/

/** The languages Tenshi has texts for. To add one, see docs/en/modules/i18n.md ("Add a language"). */
export const SUPPORTED_LANGUAGES = ["en", "es", "pt-BR", "zh-CN", "ja"] as const;

/** One of the supported languages. */
export type Language = typeof SUPPORTED_LANGUAGES[number];

/** The name of each language in its own language, as a language picker shows it. */
export const LANGUAGE_NAMES: Readonly<Record<Language, string>> = Object.freeze({
    en: "English", es: "Español", "pt-BR": "Português (Brasil)", "zh-CN": "简体中文", ja: "日本語",
});

/** The languages whose sentences are written without spaces between them (Chinese and Japanese). */
const WITHOUT_SPACES: ReadonlySet<Language> = new Set<Language>(["zh-CN", "ja"]);

/** Whether [value] is exactly one of the supported codes. */
export function isSupportedLanguage(value: unknown): value is Language {
    return typeof value === "string" && (SUPPORTED_LANGUAGES as readonly string[]).includes(value);
}

/** The Chinese of a tag: zh-CN for Simplified (zh, zh-Hans, zh-CN, zh-SG, zh-MY), null for Traditional (zh-Hant, zh-TW, zh-HK, zh-MO). */
function chineseOf(subtags: string[]): Language | null {
    if (subtags.includes("hans")) return "zh-CN";
    if (subtags.includes("hant")) return null;
    if (subtags.some(subtag => subtag === "tw" || subtag === "hk" || subtag === "mo")) return null;
    return "zh-CN";
}

/**
 * Any form of a language tag as the supported code, or null: "pt", "pt-br" and "pt_BR" are "pt-BR"; "zh", "zh-Hans", "zh-SG" and
 * "zh-CN" are "zh-CN"; "zh-TW", "zh-Hant" and "zh-HK" are null; "ja-JP" is "ja"; "es-419" and "es-MX" are "es"; "en-US" is "en".
 * A POSIX locale ("pt_BR.UTF-8") works too.
 */
export function resolveLanguage(input: unknown): Language | null {
    if (typeof input !== "string") return null;
    const tag = input.trim().split(/[.@;]/)[0].replace(/_/g, "-").toLowerCase();
    if (tag === "" || tag.length > 35 || !/^[a-z]{2,3}(-[a-z0-9]{1,8})*$/.test(tag)) return null;
    const [primary, ...subtags] = tag.split("-");
    switch (primary) {
        case "en": return "en";
        case "es": return "es";
        case "pt": return "pt-BR";
        case "ja": return "ja";
        case "zh": return chineseOf(subtags);
        default: return null;
    }
}

/**
 * The languages an Accept-Language header asks for, the preferred first (by their q value, then their order), resolved and
 * without repeats. "pt-BR,pt;q=0.9,en;q=0.8" -> ["pt-BR", "en"]. An empty or broken header is [].
 *
 * A browser set to Traditional Chinese sends "zh-TW,zh;q=0.9": the bare "zh" is its own fallback, not a wish for Simplified Chinese,
 * so it does not count when the header asks for a Traditional tag too (a "zh-CN" or "zh-Hans" written there still counts).
 */
export function languagesOfHeader(header: unknown): Language[] {
    const text = String(Array.isArray(header) ? header.join(",") : header ?? "").slice(0, 1000);
    const asked = text.split(",").map((part, index) => {
        const [tag, ...params] = part.trim().split(";");
        const q = params.map(param => /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(param)?.[1]).find(value => value !== undefined);
        return { tag: tag.trim().toLowerCase(), language: resolveLanguage(tag), weight: q === undefined ? 1 : Number(q), index };
    }).filter(item => Number.isFinite(item.weight) && item.weight > 0);
    const traditional = asked.some(item => item.language === null && /^zh[-_]/.test(item.tag));
    const wanted = asked.filter(item => item.language !== null && !(traditional && item.tag === "zh"));
    wanted.sort((a, b) => b.weight - a.weight || a.index - b.index);
    return [...new Set(wanted.map(item => item.language as Language))];
}

/** Joins whole sentences in [language]: with a space, or without one in Chinese and Japanese. Empty parts are left out. */
export function joinSentences(language: Language, parts: Array<string | null | undefined>): string {
    return parts.filter((part): part is string => typeof part === "string" && part !== "").join(WITHOUT_SPACES.has(language) ? "" : " ");
}

/**
 * What makes the languages of the configuration impossible (empty = it can start): every code of PREFERENCES.LANGUAGES must be a
 * supported code written exactly (a typo never chooses for you: "pt-br" says to write "pt-BR"), and SERVER.DEFAULT_LANGUAGE must be
 * one of them. Checked at start and on a hot reload.
 */
export function languageProblems(config: { PREFERENCES?: { LANGUAGES?: unknown }; SERVER?: { DEFAULT_LANGUAGE?: unknown } } | null | undefined): string[] {
    const problems: string[] = [];
    const listed = Array.isArray(config?.PREFERENCES?.LANGUAGES) ? (config?.PREFERENCES?.LANGUAGES as unknown[]) : [];
    const describe = (value: unknown): string => {
        const text = String(value ?? "").slice(0, 30);
        const resolved = resolveLanguage(value);
        return resolved !== null && resolved !== value ? `"${text}": write "${resolved}"`
            : `"${text}" is not a language Tenshi has texts for (${SUPPORTED_LANGUAGES.join(", ")})`;
    };
    for (const value of listed) {
        if (!isSupportedLanguage(value)) problems.push(`PREFERENCES.LANGUAGES has ${describe(value)}`);
    }
    // The configuration manager always fills the default language ("en"): only a partial configuration has none
    const fallback = config?.SERVER?.DEFAULT_LANGUAGE;
    if (fallback === undefined) return problems;
    if (!isSupportedLanguage(fallback)) {
        problems.push(`SERVER.DEFAULT_LANGUAGE ${describe(fallback)}`);
    } else if (listed.length > 0 && !listed.includes(fallback)) {
        problems.push(`SERVER.DEFAULT_LANGUAGE "${fallback}" must be one of PREFERENCES.LANGUAGES (${listed.map(value => String(value).slice(0, 10)).join(", ")})`);
    }
    return problems;
}
