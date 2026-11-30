/*
    The plain-text part of an email, made from its HTML. Every email goes out as multipart (HTML and
    text): mail clients show the HTML, text-only clients and spam filters get a readable message.
    No library: the templates are simple (tables, links, a few entities), so a small, predictable
    converter is enough.
*/

const NAMED_ENTITIES: Record<string, string> = {
    nbsp: " ", amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", copy: "©", reg: "®",
    hellip: "…", ndash: "–", mdash: "—", laquo: "«", raquo: "»",
    aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ",
    Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", Ntilde: "Ñ",
};

/** Named, decimal and hexadecimal entities; an unknown one stays as it was. */
export function decodeEntities(text: string): string {
    return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, code: string) => {
        if (/^#x/i.test(code)) {
            const value = parseInt(code.slice(2), 16);
            return Number.isFinite(value) ? String.fromCodePoint(value) : whole;
        }
        if (code.startsWith("#")) {
            const value = parseInt(code.slice(1), 10);
            return Number.isFinite(value) ? String.fromCodePoint(value) : whole;
        }
        return NAMED_ENTITIES[code] ?? whole;
    });
}

/** A link as text: "label: address" (only the label when both say the same). */
function linkText(href: string, inner: string): string {
    const label = decodeEntities(inner.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim());
    const url = decodeEntities(href.trim());
    if (!url || url.startsWith("#") || /^javascript:/i.test(url)) return label;
    const shown = url.replace(/^mailto:/i, "");
    if (!label || label === shown) return shown;
    return `${label}: ${shown}`;
}

/** The HTML of an email as plain text. Never throws; empty input gives an empty text. */
export function htmlToPlainText(html: string | null | undefined): string {
    if (!html) return "";
    let text = String(html)
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1\s*>/gi, "");

    text = text
        .replace(/<img\b[^>]*?alt\s*=\s*("([^"]*)"|'([^']*)')[^>]*>/gi, (_m, _q, a, b) => ` ${String(a ?? b ?? "").trim()} `)
        .replace(/<img\b[^>]*>/gi, " ")
        .replace(/<a\b[^>]*?href\s*=\s*("([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a\s*>/gi,
            (_m, _q, a, b, inner) => ` ${linkText(String(a ?? b ?? ""), String(inner ?? ""))} `)
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<li\b[^>]*>/gi, "\n- ")
        .replace(/<\/?(p|div|h[1-6]|tr|table|ul|ol|blockquote|section|header|footer)\b[^>]*>/gi, "\n")
        .replace(/<\/t[dh]\s*>/gi, " ")
        .replace(/<[^>]+>/g, "");

    const lines = decodeEntities(text).replace(/\r/g, "").split("\n").map(line => line.replace(/[ \t ]+/g, " ").trim());
    const out: string[] = [];
    for (const line of lines) {
        if (line === "" && (out.length === 0 || out[out.length - 1] === "")) continue;
        out.push(line);
    }
    while (out.length > 0 && out[out.length - 1] === "") out.pop();
    return out.join("\n");
}
