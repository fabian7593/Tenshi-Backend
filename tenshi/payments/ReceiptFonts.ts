import fs from "fs";
import path from "path";
import ConfigManager, { AppConfig } from "tenshi/config/ConfigManager";
import { projectRoot } from "tenshi/services/FileStorage/LocalDiskStorage";
import { Language, SUPPORTED_LANGUAGES, isSupportedLanguage } from "tenshi/i18n/Languages";
import { activeLanguages, defaultLanguage } from "tenshi/i18n/ActiveLanguages";

/*
    The font of the receipt PDF for each language (PAYMENTS.RECEIPTS.FONTS). The built-in font of the PDF (Helvetica) prints the
    letters of western languages only: English, Spanish and Portuguese need no font, Chinese and Japanese do, as in every PDF
    generator. The fonts are not part of Tenshi (they weigh megabytes): Noto Sans SC and Noto Sans JP, free under the SIL Open
    Font License 1.1, go to a folder of the project and their path to the configuration (see docs/en/modules/payments.md).

    A language that needs a font and has none (or whose file went away after the start) never prints empty boxes: the PDF is drawn
    in the default language instead, and the log says so the first time it happens (a new project starts without warnings; the
    doctor says it before the first receipt). Its email is still in the language of the person.
*/

/** The languages Helvetica cannot print. */
const NEEDS_FONT: ReadonlySet<Language> = new Set<Language>(["zh-CN", "ja"]);

/** What a font file starts with: TrueType (00010000 or "true") or OpenType with CFF outlines ("OTTO"). */
const FONT_SIGNATURES = ["00010000", "74727565", "4f54544f"];

const cache = new Map<string, Buffer>();
/** The languages whose missing font was already said in the log. */
const said = new Set<Language>();

/** The absolute path of the font of [language], or null when the configuration has none. */
export function receiptFontPath(language: Language, config: AppConfig = ConfigManager.getInstance().getConfig()): string | null {
    const file = config.PAYMENTS?.RECEIPTS?.FONTS?.[language];
    return file ? path.resolve(projectRoot(), file) : null;
}

/** Why the font file [file] cannot be used, or null when it can. */
function fontProblem(file: string): string | null {
    if (!/\.(ttf|otf)$/i.test(file)) return "is not a .ttf or .otf file";
    let start: string;
    try {
        const handle = fs.openSync(file, "r");
        try {
            const bytes = Buffer.alloc(4);
            fs.readSync(handle, bytes, 0, 4, 0);
            start = bytes.toString("hex");
        } finally {
            fs.closeSync(handle);
        }
    } catch {
        return "does not exist or cannot be read";
    }
    return FONT_SIGNATURES.includes(start) ? null : "is not a TrueType or OpenType font";
}

/** The bytes of the font of [language] (read once), or null when there is none or it cannot be read. */
export function receiptFont(language: Language): Buffer | null {
    const file = receiptFontPath(language);
    if (file === null) return null;
    const cached = cache.get(file);
    if (cached) return cached;
    if (fontProblem(file) !== null) return null;
    const bytes = fs.readFileSync(file);
    cache.set(file, bytes);
    return bytes;
}

/** The language the PDF of a receipt in [language] is drawn in: its own, or the default one when it has no font it needs. */
export function pdfLanguageOf(language: Language): Language {
    for (const candidate of [language, defaultLanguage()]) {
        if (!NEEDS_FONT.has(candidate) || receiptFont(candidate) !== null) return candidate;
    }
    return "en";
}

/** Says once per language and process that a receipt in [wanted] was drawn in [drawn] because its font is missing. */
export function sayMissingFont(wanted: Language, drawn: Language): void {
    if (wanted === drawn || said.has(wanted)) return;
    said.add(wanted);
    console.warn(`Receipts: a PDF in ${wanted} was made in ${drawn}: set its font in PAYMENTS.RECEIPTS.FONTS (npm run doctor checks it).`);
}

/** The languages that are on, need a font and have none. */
export function languagesWithoutFont(config: AppConfig): Language[] {
    return activeLanguagesOf(config).filter(language => NEEDS_FONT.has(language) && receiptFontPath(language, config) === null);
}

function activeLanguagesOf(config: AppConfig): Language[] {
    return config === ConfigManager.getInstance().getConfig() ? activeLanguages()
        : (config.PREFERENCES?.LANGUAGES ?? []).filter(isSupportedLanguage);
}

/** What makes PAYMENTS.RECEIPTS.FONTS impossible (empty = fine): an unknown language or a file that is not a readable font. */
export function receiptFontProblems(config: AppConfig): string[] {
    const problems: string[] = [];
    for (const [language, file] of Object.entries(config.PAYMENTS?.RECEIPTS?.FONTS ?? {})) {
        if (!isSupportedLanguage(language)) {
            problems.push(`PAYMENTS.RECEIPTS.FONTS has "${language.slice(0, 20)}", which is not a language of Tenshi (${SUPPORTED_LANGUAGES.join(", ")})`);
            continue;
        }
        const problem = fontProblem(path.resolve(projectRoot(), file));
        if (problem !== null) problems.push(`PAYMENTS.RECEIPTS.FONTS.${language}: the file "${file}" ${problem} (the path is relative to the project folder)`);
    }
    return problems;
}

/** What the doctor says about the fonts that are missing (nothing is broken without them). */
export function receiptFontWarnings(config: AppConfig): string[] {
    const missing = languagesWithoutFont(config);
    if (missing.length === 0) return [];
    const fallback = config.SERVER?.DEFAULT_LANGUAGE ?? "en";
    const drawn = (missing as string[]).includes(fallback) ? "en" : fallback;
    return [`the receipt PDF of people in ${missing.join(" and ")} comes in ${drawn}: set a font for ${missing.length === 1 ? "it" : "them"} in PAYMENTS.RECEIPTS.FONTS (for example Noto Sans SC and Noto Sans JP, free); their emails are in their language`];
}
