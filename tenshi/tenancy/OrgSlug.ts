/*
    The slug of a company (the address of its sign-in page, /o/{slug}/sign-in, with TENANCY.ORG_BRANDING = white_label).

    Rules: 3 to 40 characters, lower case letters, digits and single hyphens, starting and ending with a letter or a digit,
    and not one of the reserved words (they would clash with the routes of the web). The slug of a company that exists
    is made from its name and its id, so it is the same every time and two companies never get the same one.
*/

export const SLUG_MIN = 3;
export const SLUG_MAX = 40;

/** Letters and digits in groups separated by single hyphens. */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Words that are never a slug: the routes of the web and the API, and words that look official. */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
    "a", "o", "api", "app", "apps", "admin", "administrator", "assets", "auth", "billing", "blog", "callback", "dashboard", "docs",
    "help", "home", "invite", "invitation", "invitations", "login", "logout", "mail", "me", "new", "null", "oauth", "org", "orgs",
    "organization", "organizations", "password", "platform", "pricing", "public", "recover", "register", "reset", "root", "settings",
    "sign-in", "sign-up", "signin", "signup", "static", "status", "support", "system", "tenshi", "terms", "privacy", "undefined", "verify", "www",
]);

export type SlugProblem = "required" | "too_short" | "too_long" | "format" | "reserved";

/** [slug] as it must be stored, or the problem with it (the code is a stable field code of the answer). */
export function checkSlug(value: unknown): { ok: true; slug: string } | { ok: false; problem: SlugProblem } {
    if (typeof value !== "string" || value.trim() === "") return { ok: false, problem: "required" };
    const slug = value.trim();
    if (slug.length < SLUG_MIN) return { ok: false, problem: "too_short" };
    if (slug.length > SLUG_MAX) return { ok: false, problem: "too_long" };
    if (!SLUG_PATTERN.test(slug)) return { ok: false, problem: "format" };
    if (RESERVED_SLUGS.has(slug)) return { ok: false, problem: "reserved" };
    return { ok: true, slug };
}

/** The name as a slug text: no accents, lower case, hyphens between words, at most SLUG_MAX characters (may be too short or reserved). */
export function slugify(name: string): string {
    const text = String(name ?? "")
        .normalize("NFKD").replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
    return text.slice(0, SLUG_MAX).replace(/-+$/g, "");
}

const usable = (slug: string): boolean => checkSlug(slug).ok;

/**
 * The slug a company gets when it has none: its name, and when that is empty, too short, reserved or taken, the name with
 * the first characters of its id. The same name, id and taken set always give the same slug. [taken] are the slugs that
 * cannot be used (in use, or retired and still waiting).
 */
export function stableSlugFor(name: string, organizationId: string, taken: ReadonlySet<string>): string {
    const compactId = organizationId.toLowerCase().replace(/[^a-z0-9]/g, "");
    const base = slugify(name);
    if (usable(base) && !taken.has(base)) return base;
    for (const length of [6, 12, 32]) {
        const suffix = compactId.slice(0, length);
        const stem = base === "" ? "org" : base;
        const candidate = `${stem.slice(0, SLUG_MAX - suffix.length - 1).replace(/-+$/g, "")}-${suffix}`;
        if (usable(candidate) && !taken.has(candidate)) return candidate;
    }
    // An id always has 32 letters and digits: this is the whole id (it cannot be taken by another company)
    return `org-${compactId.slice(0, SLUG_MAX - 4)}`;
}
