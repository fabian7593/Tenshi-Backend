import ConfigManager from "tenshi/config/ConfigManager";

/*
    The look of the emails: the colors and the name of EMAIL.BRAND, with the text color of the main button
    chosen by contrast (WCAG 2.x) when EMAIL.BRAND.ACCENT_TEXT is "auto".
*/

export interface EmailBrand {
    name: string;
    logoUrl: string;
    accent: string;
    accentText: string;
    headerBackground: string;
    footerText: string;
    /** A link to the site of the company (COMPANY.LANDING_PAGE), may be empty */
    homeUrl: string;
}

const HEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function isHexColor(value: unknown): value is string {
    return typeof value === "string" && HEX.test(value.trim());
}

/** "#abc" and "#aabbcc" as [r, g, b] (0-255). */
export function hexToRgb(hex: string): [number, number, number] {
    let h = hex.trim().replace("#", "");
    if (h.length === 3) h = h.split("").map(c => c + c).join("");
    const n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Relative luminance of a hex color (WCAG). */
export function luminance(hex: string): number {
    const [r, g, b] = hexToRgb(hex).map(v => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast ratio (1 to 21) between two hex colors. */
export function contrastRatio(a: string, b: string): number {
    const la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Black or white, the one with more contrast over [background] (the dark text of the neon template, #04121C, instead of pure black). */
export function pickTextColor(background: string): string {
    const dark = "#04121C", light = "#FFFFFF";
    return contrastRatio(background, dark) >= contrastRatio(background, light) ? dark : light;
}

/** The brand of the emails from the configuration. Never throws: an invalid color falls back to the default. */
export function resolveBrand(): EmailBrand {
    const config = ConfigManager.getInstance().getConfig();
    const brand = config.EMAIL?.BRAND ?? ({} as any);
    const accent = isHexColor(brand.ACCENT) ? brand.ACCENT.trim() : "#38BDF8";
    const accentText = isHexColor(brand.ACCENT_TEXT) ? brand.ACCENT_TEXT.trim() : pickTextColor(accent);
    return {
        name: String(brand.NAME || config.COMPANY?.NAME || "Tenshi"),
        logoUrl: /^https?:\/\//i.test(String(brand.LOGO_URL ?? "")) ? String(brand.LOGO_URL) : "",
        accent,
        accentText,
        headerBackground: isHexColor(brand.HEADER_BACKGROUND) ? brand.HEADER_BACKGROUND.trim() : "#05070A",
        footerText: String(brand.FOOTER_TEXT ?? ""),
        homeUrl: /^https?:\/\//i.test(String(config.COMPANY?.LANDING_PAGE ?? "")) ? String(config.COMPANY.LANDING_PAGE) : "",
    };
}

/** Problems of EMAIL.BRAND for `config check` (empty when it is fine). */
export function findBrandProblems(config: any): string[] {
    const problems: string[] = [];
    const brand = config?.EMAIL?.BRAND;
    if (!brand) return problems;
    for (const key of ["ACCENT", "HEADER_BACKGROUND"]) {
        if (!isHexColor(brand[key])) problems.push(`EMAIL.BRAND.${key} is not a hex color (#RRGGBB): the default is used`);
    }
    if (brand.ACCENT_TEXT !== "auto" && !isHexColor(brand.ACCENT_TEXT)) {
        problems.push(`EMAIL.BRAND.ACCENT_TEXT must be "auto" or a hex color: "auto" is used`);
    } else if (isHexColor(brand.ACCENT_TEXT) && isHexColor(brand.ACCENT)) {
        const ratio = contrastRatio(brand.ACCENT, brand.ACCENT_TEXT);
        if (ratio < 4.5) problems.push(`EMAIL.BRAND.ACCENT_TEXT has a contrast of ${ratio.toFixed(1)}:1 over ACCENT (WCAG AA asks 4.5:1): use "auto"`);
    }
    if (brand.LOGO_URL && !/^https?:\/\//i.test(String(brand.LOGO_URL))) problems.push("EMAIL.BRAND.LOGO_URL must be an http(s) address");
    return problems;
}
