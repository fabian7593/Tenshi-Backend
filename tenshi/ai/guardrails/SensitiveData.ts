/*
    Secrets and personal data inside a text (OWASP LLM02 "Sensitive Information Disclosure"
    and LLM08 "Hidden Context Exposure"). The guardrail sensitive_data removes them from what is sent to
    a model and from what a model answers; the registry of prompts refuses a template that holds one
    (a model can repeat its prompt).

      secrets (always):   private keys, JSON Web Tokens, keys of the usual providers (cloud, AI,
                          code hosting, chat, payments), "password=..." style assignments and card
                          numbers (checked with the Luhn digit, so other long numbers stay);
      personal (PII):     e-mail addresses and phone numbers, only when asked (AI.GUARDRAILS.SENSITIVE_DATA.PII).

    Each one is replaced by [REDACTED:<kind>]. The patterns are written so this file never holds a
    real-looking key itself.
*/

export type SensitiveKind = "private_key" | "jwt" | "api_key" | "credential" | "card" | "email" | "phone";

/** One place of a text with sensitive data. */
export interface SensitiveMatch {
    kind: SensitiveKind;
    start: number;
    end: number;
}

interface SensitivePattern {
    kind: SensitiveKind;
    pattern: RegExp;
    /** The group to replace (the value of an assignment, not its name); 0 = the whole match */
    group?: number;
    /** A last check of the match (the Luhn digit of a card) */
    accept?: (text: string) => boolean;
    pii?: boolean;
}

/** Whether a number passes the Luhn check (the last digit of every card number). */
export function passesLuhn(digits: string): boolean {
    let sum = 0;
    let double = false;
    for (let i = digits.length - 1; i >= 0; i--) {
        let digit = digits.charCodeAt(i) - 48;
        if (double) {
            digit *= 2;
            if (digit > 9) digit -= 9;
        }
        sum += digit;
        double = !double;
    }
    return digits.length > 0 && sum % 10 === 0;
}

const PATTERNS: SensitivePattern[] = [
    { kind: "private_key", pattern: /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[\s\S]*?-----END [A-Z ]{0,30}PRIVATE KEY-----/g },
    // A JSON Web Token: three base64url parts, the first one starts with {" encoded
    { kind: "jwt", pattern: /\be[y]J[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
    // Cloud access keys (A K I A / A S I A + 16)
    { kind: "api_key", pattern: /\b(?:A[K]IA|A[S]IA)[0-9A-Z]{16}\b/g },
    // Google API keys (A I z a + 35)
    { kind: "api_key", pattern: /\bA[I]za[0-9A-Za-z_-]{35}\b/g },
    // OpenAI and Anthropic style keys: sk-<optional word>-<long text>
    { kind: "api_key", pattern: /\bs[k]-(?:[a-z0-9]{2,12}-){0,2}[A-Za-z0-9_-]{20,}/g },
    // Groq, GitHub, Slack, Stripe
    { kind: "api_key", pattern: /\bg[s]k_[A-Za-z0-9]{20,}\b/g },
    { kind: "api_key", pattern: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g },
    { kind: "api_key", pattern: /\bxo[x][abpr]-[A-Za-z0-9-]{10,}\b/g },
    { kind: "api_key", pattern: /\b[rs][k]_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
    // password = ..., "api_key": "...", token: ... (only the value is replaced)
    {
        kind: "credential", group: 2,
        pattern: /\b((?:pass(?:word|wd)?|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["']?)([^\s"',;]{6,})/gi,
    },
    // 13 to 19 digits, maybe split by spaces or dashes, that pass the Luhn check
    { kind: "card", pattern: /\b\d(?:[ -]?\d){12,18}\b/g, accept: (text) => passesLuhn(text.replace(/[ -]/g, "")) },
    { kind: "email", pii: true, pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
    { kind: "phone", pii: true, pattern: /(?<![\w+])\+?(?:\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?)?\d{3,4}[\s.-]\d{3,4}(?:[\s.-]\d{2,4})?(?![\w])/g },
];

export interface SensitiveOptions {
    /** Also e-mail addresses and phone numbers */
    pii?: boolean;
}

/** The places of [text] with secrets (and, with pii, personal data), without overlaps, in order. */
export function findSensitive(text: string, options: SensitiveOptions = {}): SensitiveMatch[] {
    const value = String(text ?? "");
    const found: SensitiveMatch[] = [];
    for (const item of PATTERNS) {
        if (item.pii && !options.pii) continue;
        for (const match of value.matchAll(item.pattern)) {
            const part = item.group ? match[item.group] : match[0];
            if (part === undefined || (item.accept && !item.accept(part))) continue;
            const start = (match.index ?? 0) + (item.group ? match[0].indexOf(part, match[1]?.length ?? 0) : 0);
            const end = start + part.length;
            if (!found.some(other => start < other.end && end > other.start)) {
                found.push({ kind: item.kind, start, end });
            }
        }
    }
    return found.sort((a, b) => a.start - b.start);
}

/** [text] with each sensitive part replaced by [REDACTED:<kind>], and the kinds found. */
export function redactSensitive(text: string, options: SensitiveOptions = {}): { text: string; kinds: SensitiveKind[] } {
    const value = String(text ?? "");
    const found = findSensitive(value, options);
    if (found.length === 0) return { text: value, kinds: [] };
    let result = "";
    let position = 0;
    for (const match of found) {
        result += value.slice(position, match.start) + `[REDACTED:${match.kind}]`;
        position = match.end;
    }
    return { text: result + value.slice(position), kinds: [...new Set(found.map(match => match.kind))] };
}
