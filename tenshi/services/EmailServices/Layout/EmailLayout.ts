import { EmailBrand } from "tenshi/services/EmailServices/Layout/EmailBrand";

/*
    The one base template of every email of Tenshi: a dark header with the diamond and the name, a light card
    over a soft gray background, and a footer. Safe for mail clients: tables, inline CSS, 600 px at most, no
    script, and the logo is optional (the name is text). The dark mode uses prefers-color-scheme where the
    client supports it (Apple Mail, Gmail apps, Outlook.com); the rest keep the light card.

    Every text that arrives here is already HTML (the renderer escapes the data of the user).
*/

export type EmailScheme = "auto" | "light" | "dark";

export interface EmailLayoutInput {
    language: string;
    brand: EmailBrand;
    title: string;
    /** The hidden line that mail clients show next to the subject */
    preheader: string;
    greeting?: string;
    paragraphs: string[];
    button?: { label: string; url: string };
    /** "If the button does not work, copy this link" (needs button) */
    fallback?: string;
    /** A highlighted piece of data (a code, a new address...) */
    box?: { label: string; value: string };
    /** "If it was not you..." (emails of security) */
    securityNote?: string;
    /** Why the person receives this email */
    reason: string;
    unsubscribe?: { label: string; url: string };
    /** auto: light card with a dark-mode media query; light/dark: fixed (the preview) */
    scheme?: EmailScheme;
}

const LATIN_FONTS = "Inter,'Segoe UI',Roboto,Helvetica,Arial";

/**
 * The fonts of the texts: the Latin ones and then the system fonts that have Chinese and Japanese letters (an email downloads no
 * font). Japanese and Chinese share characters with a different shape, so the fonts of the language of the email go first.
 */
export function emailFontStack(language: string): string {
    const japanese = "'Hiragino Sans','Yu Gothic','Noto Sans CJK JP'";
    const chinese = "'PingFang SC','Microsoft YaHei','Noto Sans CJK SC'";
    return `${LATIN_FONTS},${language === "ja" ? `${japanese},${chinese}` : `${chinese},${japanese}`},sans-serif`;
}

/** Light and dark palette of the card (the neon tokens of the front end). */
const LIGHT = { page: "#F5F7FB", card: "#FFFFFF", border: "#DCE3EC", text: "#0B1220", muted: "#526075", box: "#EEF2F7" };
const DARK = { page: "#07090D", card: "#0D1117", border: "#1F2836", text: "#E6EDF5", muted: "#8D9AAD", box: "#141B26" };

export function escapeHtml(value: unknown): string {
    return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function darkCss(): string {
    return `
        body, .em-page { background-color: ${DARK.page} !important; }
        .em-card { background-color: ${DARK.card} !important; border-color: ${DARK.border} !important; }
        .em-text { color: ${DARK.text} !important; }
        .em-muted { color: ${DARK.muted} !important; }
        .em-box { background-color: ${DARK.box} !important; border-color: ${DARK.border} !important; }
        .em-rule { border-color: ${DARK.border} !important; }
        .em-out { border-color: ${DARK.muted} !important; }`;
}

/** The whole email as HTML. */
export function renderEmailLayout(input: EmailLayoutInput): string {
    const { brand } = input;
    const scheme = input.scheme ?? "auto";
    const c = scheme === "dark" ? DARK : LIGHT;
    const lang = escapeHtml(input.language);
    const FONT = emailFontStack(input.language);
    const name = escapeHtml(brand.name);
    const accent = escapeHtml(brand.accent);

    // The name is text, so it shows even when images are blocked; the logo, when there is one, goes before it with its alt
    const logo = brand.logoUrl
        ? `<img src="${escapeHtml(brand.logoUrl)}" alt="${name}" height="28" style="display:inline-block;height:28px;width:auto;border:0;vertical-align:middle;margin-right:10px;" />`
        : `<span style="color:${accent};font-size:22px;line-height:28px;vertical-align:middle;margin-right:8px;">&#9670;</span>`;
    const wordmark = `<span style="font-family:${FONT};font-size:18px;font-weight:800;letter-spacing:2px;color:#FFFFFF;vertical-align:middle;text-transform:uppercase;">${name}</span>`;
    const headerInner = brand.homeUrl
        ? `<a href="${escapeHtml(brand.homeUrl)}" target="_blank" style="text-decoration:none;color:#FFFFFF;">${logo}${wordmark}</a>`
        : `${logo}${wordmark}`;

    const paragraphs = input.paragraphs.map(p =>
        `<p class="em-text" style="margin:0 0 16px 0;font-family:${FONT};font-size:16px;line-height:24px;color:${c.text};">${p}</p>`).join("\n");

    const greeting = input.greeting
        ? `<p class="em-text" style="margin:0 0 16px 0;font-family:${FONT};font-size:16px;line-height:24px;color:${c.text};">${input.greeting}</p>` : "";

    const box = input.box
        ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px 0;"><tr>
            <td class="em-box" style="background-color:${c.box};border:1px solid ${c.border};border-radius:10px;padding:16px;text-align:center;">
              <div class="em-muted" style="font-family:${FONT};font-size:12px;line-height:16px;letter-spacing:1px;text-transform:uppercase;color:${c.muted};margin-bottom:8px;">${input.box.label}</div>
              <div class="em-text" style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',monospace;font-size:20px;line-height:28px;font-weight:700;color:${c.text};word-break:break-all;">${input.box.value}</div>
            </td></tr></table>` : "";

    // A bulletproof button: the colored cell is the button and the link fills it
    const button = input.button
        ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px 0;"><tr>
            <td align="center" bgcolor="${accent}" style="border-radius:10px;background-color:${accent};">
              <a href="${escapeHtml(input.button.url)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:16px;font-weight:700;line-height:20px;color:${escapeHtml(brand.accentText)};text-decoration:none;border-radius:10px;">${input.button.label}</a>
            </td></tr></table>
          <p class="em-muted" style="margin:0 0 20px 0;font-family:${FONT};font-size:13px;line-height:20px;color:${c.muted};">${input.fallback ?? ""}<br /><a href="${escapeHtml(input.button.url)}" target="_blank" style="color:${accent};word-break:break-all;">${escapeHtml(input.button.url)}</a></p>` : "";

    const security = input.securityNote
        ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 0 0;"><tr>
            <td class="em-box" style="background-color:${c.box};border-left:4px solid ${accent};border-radius:6px;padding:12px 16px;">
              <p class="em-muted" style="margin:0;font-family:${FONT};font-size:14px;line-height:21px;color:${c.muted};">${input.securityNote}</p>
            </td></tr></table>` : "";

    // The way out of the news is a button of its own under the card, never a word lost in the small print
    const unsubscribe = input.unsubscribe
        ? `<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto 14px auto;border-collapse:separate;"><tr>
            <td class="em-out" align="center" style="border:1px solid ${c.muted};border-radius:8px;">
              <a class="em-muted" href="${escapeHtml(input.unsubscribe.url)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:10px 20px;font-family:${FONT};font-size:14px;font-weight:600;line-height:20px;color:${c.muted};text-decoration:none;">${input.unsubscribe.label}</a>
            </td></tr></table>` : "";
    const footerText = brand.footerText ? `<br />${escapeHtml(brand.footerText)}` : "";

    const forcedDark = scheme === "dark" ? `<style type="text/css">${darkCss()}</style>` : "";
    const autoDark = scheme === "auto" ? `<style type="text/css">@media (prefers-color-scheme: dark) {${darkCss()}}</style>` : "";
    const colorScheme = scheme === "auto" ? "light dark" : scheme;

    return `<!doctype html>
<html lang="${lang}" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="x-ua-compatible" content="ie=edge" />
<meta name="color-scheme" content="${colorScheme}" />
<meta name="supported-color-schemes" content="${colorScheme}" />
<title>${input.title}</title>
<style type="text/css">
  body { margin:0; padding:0; width:100% !important; -webkit-text-size-adjust:100%; -ms-text-size-adjust:100%; }
  table { border-collapse:collapse; mso-table-lspace:0pt; mso-table-rspace:0pt; }
  img { -ms-interpolation-mode:bicubic; }
  a[x-apple-data-detectors] { color:inherit !important; text-decoration:none !important; }
  @media only screen and (max-width:620px) { .em-wrap { width:100% !important; } .em-pad { padding:24px 20px !important; } }
</style>
${autoDark}${forcedDark}
</head>
<body class="em-page" style="margin:0;padding:0;background-color:${c.page};">
<div style="display:none;max-height:0;overflow:hidden;font-size:1px;line-height:1px;color:${c.page};opacity:0;">${input.preheader}</div>
<table role="presentation" class="em-page" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${c.page};">
  <tr><td align="center" style="padding:24px 12px;">
    <table role="presentation" class="em-wrap" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:100%;">
      <tr><td bgcolor="${escapeHtml(brand.headerBackground)}" style="background-color:${escapeHtml(brand.headerBackground)};border-radius:14px 14px 0 0;padding:22px 32px;text-align:left;">${headerInner}</td></tr>
      <tr><td class="em-card em-pad" bgcolor="${c.card}" style="background-color:${c.card};border:1px solid ${c.border};border-top:0;border-radius:0 0 14px 14px;padding:32px;">
        <h1 class="em-text" style="margin:0 0 20px 0;font-family:${FONT};font-size:24px;line-height:30px;font-weight:800;color:${c.text};">${input.title}</h1>
        ${greeting}
        ${paragraphs}
        ${box}
        ${button}
        ${security}
      </td></tr>
      <tr><td align="center" style="padding:20px 16px 0 16px;">
        ${unsubscribe}<p class="em-muted" style="margin:0;font-family:${FONT};font-size:12px;line-height:18px;color:${c.muted};">${input.reason}${footerText}<br />&copy; ${new Date().getFullYear()} ${name}</p>
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}
