import { FieldErrorParams, invalidFactory } from "@TenshiJS/errors/FieldErrors";
import { normalizeHexColor } from "@TenshiJS/tenancy/BrandingContrast";
import { CUSTOM_DOMAIN_MAX, CustomDomainProblem, VERIFY_LABEL, checkCustomDomain } from "@TenshiJS/tenancy/CustomDomain";
import { checkSlug } from "@TenshiJS/tenancy/OrgSlug";
import { OrganizationRuleError } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

/*
    The bodies of the routes of the branding of a company (spec 110, section 6). A mistake throws OrganizationRuleError "invalid"
    with the stable code of the field (data.errors), the same way as the rest of the organizations.
*/

const invalid = invalidFactory(message => new OrganizationRuleError("invalid", message));

/** The longest name a company may show (the same as its name). */
export const DISPLAY_NAME_MAX = 150;

/** What PUT /organization/branding changes: a field that is not in the body stays as it is (undefined); null clears it. */
export interface BrandingChange {
    displayName?: string | null;
    accentColor?: string | null;
    hidePoweredBy?: boolean;
    slug?: string;
}

/** PUT /organization/branding: { display_name?, accent_color?, hide_powered_by?, slug? }; at least one. */
export function parseBrandingChange(body: unknown): BrandingChange {
    const source = (body ?? {}) as Record<string, unknown>;
    const change: BrandingChange = {};

    if (source.display_name !== undefined) {
        if (source.display_name === null) {
            change.displayName = null;
        } else if (typeof source.display_name !== "string" || source.display_name.trim() === "") {
            throw invalid("display_name", "invalid", "display_name is a text of 1 to 150 characters, or null to use the name of the company");
        } else if (source.display_name.trim().length > DISPLAY_NAME_MAX) {
            throw invalid("display_name", "too_long", "display_name is a text of 1 to 150 characters, or null to use the name of the company", { max: DISPLAY_NAME_MAX });
        } else {
            change.displayName = source.display_name.trim();
        }
    }

    if (source.accent_color !== undefined) {
        if (source.accent_color === null) {
            change.accentColor = null;
        } else {
            const color = normalizeHexColor(source.accent_color);
            if (color === null) throw invalid("accent_color", "format", "accent_color is a hex color like #0369a1, or null to use the color of the SaaS");
            change.accentColor = color;
        }
    }

    if (source.hide_powered_by !== undefined) {
        if (typeof source.hide_powered_by !== "boolean") throw invalid("hide_powered_by", "invalid", "hide_powered_by is true or false");
        change.hidePoweredBy = source.hide_powered_by;
    }

    if (source.slug !== undefined) {
        const checked = checkSlug(source.slug);
        if (!checked.ok) {
            // "reserved" is a closed list of words: the client shows its own text for the field code "invalid" with params.reason
            const code = checked.problem === "reserved" ? "invalid" : checked.problem;
            throw invalid("slug", code, "slug is 3 to 40 characters: lower case letters, digits and single hyphens, and not a reserved word",
                checked.problem === "reserved" ? { reason: "reserved" } : checked.problem === "too_short" ? { min: 3 } : checked.problem === "too_long" ? { max: 40 } : undefined);
        }
        change.slug = checked.slug;
    }

    if (Object.keys(change).length === 0) {
        throw invalid("display_name", "required", "Send at least one of display_name, accent_color, hide_powered_by or slug");
    }
    return change;
}

/** POST /organization/branding/logo: { upload_id }, the id of a finished upload of the person (the tus id, 32 hex characters). */
export function parseLogoUpload(body: unknown): string {
    const value = (body as { upload_id?: unknown } | null)?.upload_id;
    if (typeof value !== "string" || value.trim() === "") throw invalid("upload_id", "required", "upload_id is required: the tus id of a finished upload of yours");
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(value.trim())) throw invalid("upload_id", "format", "upload_id is the tus id of the upload (the last part of its address)");
    return value.trim();
}

/** What each mistake of a custom domain is called in the answer, and the text for the developer. */
const DOMAIN_PROBLEMS: Record<CustomDomainProblem, { code: "required" | "too_long" | "format" | "invalid"; message: string; params?: FieldErrorParams }> = {
    required: { code: "required", message: "domain is required: a subdomain of yours, like app.acme.com" },
    too_long: { code: "too_long", message: `domain is too long: with its TXT record it takes ${CUSTOM_DOMAIN_MAX} characters at most`, params: { max: CUSTOM_DOMAIN_MAX - VERIFY_LABEL.length - 1 } },
    format: { code: "format", message: "domain is a name like app.acme.com: no path, port or spaces" },
    ip_address: { code: "invalid", message: "domain is a name like app.acme.com, not an IP address", params: { reason: "ip_address" } },
    reserved_name: { code: "invalid", message: "That ending is reserved for local networks and tests: it can never be on the internet", params: { reason: "reserved_name" } },
    root_domain: { code: "invalid", message: "Use a subdomain, like app.acme.com: the root of a domain cannot have a CNAME record", params: { reason: "root_domain" } },
    own_domain: { code: "invalid", message: "That domain belongs to this application: use a subdomain of yours", params: { reason: "own_domain" } },
};

/** PUT /organization/branding/domain: { domain }, as it is stored. [own]: the domains of the SaaS, which no company may use. */
export function parseCustomDomain(body: unknown, own: ReadonlyArray<string>): string {
    const checked = checkCustomDomain((body as { domain?: unknown } | null)?.domain, own);
    if (checked.ok) return checked.domain;
    const problem = DOMAIN_PROBLEMS[checked.problem];
    throw invalid("domain", problem.code, problem.message, problem.params);
}

/** GET /organization/branding/public?slug=: the slug asked for; null when it cannot be a slug (the route then answers the same 404 as a missing one). */
export function slugOfQuery(value: unknown): string | null {
    const checked = checkSlug(typeof value === "string" ? value.trim().toLowerCase() : value);
    return checked.ok ? checked.slug : null;
}
