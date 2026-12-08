/*
    The contrast rule of the accent color of a company (TENANCY.ORG_BRANDING = basic or white_label).

    The formula is the one of WCAG 2.x (the industry standard, also used by browsers' accessibility audits):

        channel = c / 255;  c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ^ 2.4
        luminance L = 0.2126 R + 0.7152 G + 0.0722 B                  (relative luminance, 0 black .. 1 white)
        ratio = (L_light + 0.05) / (L_dark + 0.05)                    (1 .. 21)

    A company has ONE accent for both themes of the web, and the accent paints things that are not text (buttons, borders,
    focus rings, icons): the level that applies is WCAG 1.4.11 "non-text contrast" (AA), 3:1, against the background of
    each theme. The text that sits ON the accent is black or white, whichever has the higher ratio (the web's
    `ON_ACCENT: "auto"`); it must reach 4.5:1 (AA for normal text), which black or white always do for some of the two.

    The backgrounds are the ones of the strictest surfaces of the web templates: white for the light theme and the lightest
    dark surface for the dark theme. An accent that reaches 3:1 on these reaches it on every template background.
*/

/** The reference backgrounds of the two themes of the web. */
export const BRANDING_BACKGROUNDS = Object.freeze({ light: "#ffffff", dark: "#17131f" });

/** The least ratio of the accent against the background of a theme (WCAG 1.4.11, non-text contrast, level AA). */
export const ACCENT_MIN_CONTRAST = 3;

/** The least ratio of the text on the accent (WCAG 1.4.3, normal text, level AA). */
export const ON_ACCENT_MIN_CONTRAST = 4.5;

export interface Rgb { r: number; g: number; b: number }

/** "#rgb" or "#rrggbb" (any case) as numbers; null when it is not a hex color. */
export function parseHexColor(text: unknown): Rgb | null {
    if (typeof text !== "string") return null;
    const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(text.trim());
    if (match === null) return null;
    const hex = match[1].length === 3 ? match[1].split("").map(char => char + char).join("") : match[1];
    return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16) };
}

/** The color as "#rrggbb" in lower case (what is stored); null when it is not a hex color. */
export function normalizeHexColor(text: unknown): string | null {
    const rgb = parseHexColor(text);
    if (rgb === null) return null;
    return "#" + [rgb.r, rgb.g, rgb.b].map(value => value.toString(16).padStart(2, "0")).join("");
}

const channel = (value: number): number => {
    const unit = value / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
};

/** The relative luminance of a color (WCAG 2.x), 0 to 1. */
export function relativeLuminance(color: Rgb): number {
    return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

/** The contrast ratio of two colors (WCAG 2.x), 1 to 21. */
export function contrastRatio(a: Rgb, b: Rgb): number {
    const [light, dark] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
    return (light + 0.05) / (dark + 0.05);
}

/** A ratio rounded to 2 decimals (what the answers show). */
const round2 = (value: number): number => Math.round(value * 100) / 100;

/** What one theme says about an accent. */
export interface ThemeContrast {
    theme: "light" | "dark";
    background: string;
    ratio: number;
    required: number;
    ok: boolean;
    /** Why it fails: the accent is too light for a light background, or too dark for a dark one; null when it passes */
    reason: "too_light" | "too_dark" | null;
}

export interface AccentContrast {
    accent: string;
    themes: ThemeContrast[];
    /** The color of the text on the accent ("auto": black or white, the higher ratio) and its ratio */
    on_accent: { color: "#000000" | "#ffffff"; ratio: number; required: number; ok: boolean };
    ok: boolean;
}

/** The contrast of [accent] ("#rrggbb") on both themes and the text on it; throws on something that is not a hex color. */
export function accentContrast(accent: string): AccentContrast {
    const rgb = parseHexColor(accent);
    if (rgb === null) throw new Error(`Not a hex color: ${accent}`);
    const themes: ThemeContrast[] = (["light", "dark"] as const).map(theme => {
        const background = BRANDING_BACKGROUNDS[theme];
        const ratio = contrastRatio(rgb, parseHexColor(background) as Rgb);
        const ok = ratio >= ACCENT_MIN_CONTRAST;
        return { theme, background, ratio: round2(ratio), required: ACCENT_MIN_CONTRAST, ok, reason: ok ? null : theme === "light" ? "too_light" : "too_dark" } as ThemeContrast;
    });
    const withBlack = contrastRatio(rgb, { r: 0, g: 0, b: 0 });
    const withWhite = contrastRatio(rgb, { r: 255, g: 255, b: 255 });
    const color = withBlack >= withWhite ? "#000000" : "#ffffff";
    const onRatio = Math.max(withBlack, withWhite);
    return {
        accent,
        themes,
        on_accent: { color, ratio: round2(onRatio), required: ON_ACCENT_MIN_CONTRAST, ok: onRatio >= ON_ACCENT_MIN_CONTRAST },
        ok: themes.every(item => item.ok) && onRatio >= ON_ACCENT_MIN_CONTRAST,
    };
}
