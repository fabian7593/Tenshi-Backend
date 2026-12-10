import { OPTIONAL_SECRETS, REQUIRED_SECRETS } from "tenshi/config/StartupGuard";

/*
    What counts as the name of a secret. One rule for every command that takes a name from a person: the installer (npm run tenshi init)
    refuses a flag or an answer with one, config set refuses to write it, config get refuses to show it, and plans apply refuses a file
    that has one. It looks at the NAME. config set and get let one kind of name pass: a key that Tenshi reads as a number or a switch
    (AUTH.PASSWORD_POLICY.MIN_LENGTH), which cannot hold a secret. isSecretValue is the second net: a secret written by mistake under a
    harmless name.
*/

/** A name that looks like it holds a secret. */
export const SECRET_NAME = /(pass(word|wd)?|secret|token|api[-_]?key|private[-_]?key|credential)/i;

/** What the secret keys of the providers start with (Stripe sk_, rk_ and whsec_, the AI ones sk-), and an address with a password inside. */
const SECRET_VALUE = /^(sk|rk)_(test|live)_|^whsec_|^sk-|:\/\/[^/\s@]*:[^/\s@]+@/;

/** Whether the text [value] is a secret by itself, whatever the name of its key. */
export function isSecretValue(value: unknown): boolean {
    return typeof value === "string" && SECRET_VALUE.test(value.trim());
}

/**
 * The first key of [value] (at any depth) that looks like a secret, as a path; null when there is none. [counts] says which values can
 * be one (by default any: the limit "ai_tokens_per_month": 1000 of a plan is a number, not a secret).
 */
export function secretKeyIn(value: unknown, where = "", counts: (inner: unknown) => boolean = () => true): string | null {
    if (value === null || typeof value !== "object") return null;
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
        const here = where === "" ? key : `${where}.${key}`;
        if ((SECRET_NAME.test(key) && counts(inner)) || isSecretValue(inner)) return here;
        const deeper = secretKeyIn(inner, here, counts);
        if (deeper !== null) return deeper;
    }
    return null;
}

/** Whether the key [dottedPath] of the configuration holds a secret: by its name, or because the start guard says so (the encryption keys). */
export function isSecretPath(dottedPath: string): boolean {
    const path = dottedPath.toUpperCase();
    return SECRET_NAME.test(dottedPath) || REQUIRED_SECRETS.includes(path) || OPTIONAL_SECRETS.includes(path);
}
