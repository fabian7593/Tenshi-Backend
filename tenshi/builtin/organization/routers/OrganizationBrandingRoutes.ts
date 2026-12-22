import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import OrganizationBrandingController from "@TenshiJS/builtin/organization/controllers/OrganizationBrandingController";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";
import { BRANDING_APPLIED, DOMAIN_VERIFICATION, ORGANIZATION_BRANDING } from "@TenshiJS/builtin/organization/OrganizationSchemas";

/**
 * The branding of the active company (TENANCY.ORG_BRANDING = basic or white_label; multi-tenant only: 404 in single mode and 404
 * branding_off with the switch off). The company is always the one of the token: no route takes a company id, so no platform role changes
 * the branding of a company unless it enters as support.
 *
 *   GET    /organization/branding                 what the company saved, what applies now and the limits (organization.update)
 *   PUT    /organization/branding                 { display_name?, accent_color?, hide_powered_by?, slug? }  (organization.update)
 *   POST   /organization/branding/logo            { upload_id }: the logo is a finished upload of the person   (organization.update)
 *   DELETE /organization/branding/logo            no logo                                                      (organization.update)
 *   PUT    /organization/branding/domain          { domain }: the custom domain, pending until it is proved     (organization.update)
 *   POST   /organization/branding/domain/verify   asks the DNS for the TXT record now                          (organization.update)
 *   DELETE /organization/branding/domain          no custom domain                                             (organization.update)
 *   GET    /organization/branding/public?slug=    PUBLIC (API key, no JWT): what a stranger sees of a white label company
 *   GET    /organization/branding/logo_file/:file PUBLIC (no key, no JWT): the logo as an image
 *
 * The custom domain (2.1q) also needs TENANCY.CUSTOM_DOMAINS (404 custom_domains_off). Its public routes are in PublicDomainRoutes.ts.
 */
class OrganizationBrandingRoutes extends GenericRoutes {

    constructor() {
        super(new OrganizationBrandingController(), "/organization/branding");
    }

    private handler(req: Request, res: Response, method: string, permission: string | null = ORGANIZATION_PERMISSIONS.UPDATE): RequestHandler {
        const builder = new RequestHandlerBuilder(res, req).setMethod(method);
        if (permission !== null) builder.requirePermission(permission);
        return builder.build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as OrganizationBrandingController;

        this.router.get(base, (req: Request, res: Response) => controller().get(this.handler(req, res, "getOrganizationBranding")));
        this.router.put(base, (req: Request, res: Response) => controller().update(this.handler(req, res, "updateOrganizationBranding")));
        this.router.post(`${base}/logo`, (req: Request, res: Response) => controller().setLogo(this.handler(req, res, "setOrganizationLogo")));
        this.router.delete(`${base}/logo`, (req: Request, res: Response) => controller().removeLogo(this.handler(req, res, "removeOrganizationLogo")));
        this.router.put(`${base}/domain`, (req: Request, res: Response) => controller().saveDomain(this.handler(req, res, "saveOrganizationDomain")));
        this.router.post(`${base}/domain/verify`, (req: Request, res: Response) => controller().verifyDomain(this.handler(req, res, "verifyOrganizationDomain")));
        this.router.delete(`${base}/domain`, (req: Request, res: Response) => controller().removeDomain(this.handler(req, res, "removeOrganizationDomain")));
        this.router.get(`${base}/public`, (req: Request, res: Response) => controller().publicRead(this.handler(req, res, "getPublicOrganizationBranding", null)));
        this.router.get(`${base}/logo_file/:file`, (req: Request, res: Response) => controller().publicLogo(this.handler(req, res, "getOrganizationLogoFile", null)));

        const customDomain = {
            enabled: true, included: true, domain: "app.example-agency.com", status: "pending", applied: false, url: null, target: "domains.mysaas.com",
            records: [
                { type: "CNAME", name: "app.example-agency.com", value: "domains.mysaas.com" },
                { type: "TXT", name: "_tenshi-verify.app.example-agency.com", value: "5f2c9e0b7a6d4c3e8f1a2b3c4d5e6f70" },
            ],
            verified_at: null, checked_at: null, failed_checks: 0,
        };
        const example = {
            mode: "white_label", level: "white_label", applied: true, plan: "pro", features: { branding: true, white_label: true, custom_domain: true },
            name: "Example Inc.", display_name: "Example", accent_color: "#0369a1", hide_powered_by: true, slug: "example",
            logo: { url: "/organization/branding/logo_file/3f9a1c5e7b2d4a6c8e0f1a2b.png", content_type: "image/png", width: 256, height: 256 },
            on_accent: { color: "#ffffff", ratio: 5.93 },
            custom_domain: customDomain,
            limits: {
                logo: { max_bytes: 524288, min_pixels: 64, max_pixels: 2048, content_types: ["image/png", "image/jpeg", "image/webp"] },
                slug: { min_length: 3, max_length: 40, wait_days: 90 },
                accent: { min_contrast: 3, on_accent_min_contrast: 4.5, light_background: "#ffffff", dark_background: "#17131f" },
            },
            logo_uploads_available: true,
        };
        const appliedExample = { display_name: "Example", logo_url: "/organization/branding/logo_file/3f9a1c5e7b2d4a6c8e0f1a2b.png", accent_color: "#0369a1", hide_powered_by: true };

        this.describe("get", base, {
            summary: "The branding of the active company: what it saved, what applies now and the limits",
            description: "Needs organization.update. mode is TENANCY.ORG_BRANDING (404 reason branding_off when it is off). level is what applies to this company now: " +
                "the switch and its plan together (the plan features branding and white_label). With level none (the plan was lowered) the saved values are still here but " +
                "nothing applies them; they are never erased. limits tells the form the size of the logo, the slug rules and the contrast it needs. " +
                "custom_domain is the custom domain of the company, its state and the two DNS records to create.",
            response: ORGANIZATION_BRANDING, responseExample: example,
        });
        this.describe("put", base, {
            summary: "Change the branding of the active company (a field that is not sent stays; null clears display_name and accent_color)",
            description: "Needs organization.update and the plan feature branding. accent_color (#rgb or #rrggbb) is checked against the WCAG 2.x contrast on the light and the dark theme " +
                "(400 reason low_contrast with data.details: one entry per theme with ok, reason too_light or too_dark, the ratio and the one required) and the text on it (black or white). " +
                "hide_powered_by and slug are white label: they need TENANCY.ORG_BRANDING white_label (404 reason white_label_off) and the plan feature white_label (402 reason feature_not_in_plan). " +
                "slug is 3 to 40 characters, lower case letters, digits and single hyphens, not a reserved word; another company has it: 409 reason slug_taken; another company gave it up less than " +
                "90 days ago: 409 reason slug_retired with available_at. The slug the company gives up is held back from other companies for 90 days.",
            // The company is the one of the token: an update without an id in the path takes none in the query either
            query: {},
            body: {
                type: "object",
                properties: {
                    display_name: { type: ["string", "null"], maxLength: 150, description: "The name shown when it differs from the name of the company; null clears it" },
                    accent_color: { type: ["string", "null"], description: "A hex color (#0369a1); null clears it" },
                    hide_powered_by: { type: "boolean", description: "White label: hide the brand of the SaaS" },
                    slug: { type: "string", minLength: 3, maxLength: 40, description: "White label: the address of the sign-in page /o/{slug}/sign-in" },
                },
            },
            example: { display_name: "Example", accent_color: "#0369a1", hide_powered_by: true, slug: "example" },
            response: ORGANIZATION_BRANDING, responseExample: example,
        });
        this.describe("post", `${base}/logo`, {
            summary: "Set the logo from a finished upload of the person",
            description: "Needs organization.update and the plan feature branding. Upload the file first (module uploads, tus: POST /uploads/files) and send its upload id here. " +
                "The type is read from the bytes: PNG, JPEG or WebP (never SVG), at most 512 KB, 64 to 2048 pixels on each side; otherwise 400 with data.errors upload_id and params.reason " +
                "(not_complete, file_size, dimensions, unsupported_type). The bytes are copied, so the upload may be cleaned later. Without the module uploads: 404 reason uploads_off.",
            body: { type: "object", required: ["upload_id"], properties: { upload_id: { type: "string", description: "The tus id of a finished upload of yours (the last part of its address)" } } },
            example: { upload_id: "b93ce671e04da111488270d2bf320384" },
            response: ORGANIZATION_BRANDING, responseExample: example,
        });
        this.describe("delete", `${base}/logo`, {
            summary: "Remove the logo of the active company",
            description: "Needs organization.update. The company has no logo afterwards; the stored file is kept (nothing is deleted).",
            response: ORGANIZATION_BRANDING, responseExample: { ...example, logo: null },
        });
        this.describe("put", `${base}/domain`, {
            summary: "Save the custom domain of the active company (it waits for its TXT record)",
            description: "Needs organization.update, TENANCY.CUSTOM_DOMAINS (404 reason custom_domains_off) and the plan features white_label and custom_domain (402 reason feature_not_in_plan). " +
                "domain is a subdomain (app.acme.com): never the root (a root cannot have a CNAME), an IP, a local name or a name of this application; letters outside English are stored in Punycode. " +
                "A mistake is a 400 with data.errors domain: required, too_long, format, or invalid with params.reason root_domain, ip_address, reserved_name or own_domain. " +
                "The answer has the two DNS records to create (custom_domain.records); then POST /organization/branding/domain/verify. The domain it had stops working at once; the same one again changes nothing. " +
                "Another company has it: 409 reason domain_taken. When that company never proved it, data.records has the TXT record that proves it is yours: create it and send the domain again, and it is yours, verified.",
            body: { type: "object", required: ["domain"], properties: { domain: { type: "string", maxLength: 253, description: "A subdomain of the customer: app.acme.com" } } },
            example: { domain: "app.example-agency.com" },
            response: ORGANIZATION_BRANDING, responseExample: example, errors: [402],
        });
        this.describe("post", `${base}/domain/verify`, {
            noBody: true,
            summary: "Check the DNS records of the custom domain now",
            description: "Needs organization.update and the same switches and plan as saving it. It always answers 200: verified says whether the TXT record has the value, and check says what the DNS has now " +
                "(ok, missing, different with the values found, or unavailable when the DNS did not answer). The CNAME only informs: a proxy hides it. A change of DNS takes from minutes to 48 hours. " +
                "A domain that already works does not stop because of this check: only 3 daily checks in a row without the record do that. Without a domain: 409 reason domain_not_set.",
            response: DOMAIN_VERIFICATION,
            responseExample: {
                verified: false, custom_domain: customDomain,
                check: {
                    txt: { result: "missing", name: "_tenshi-verify.app.example-agency.com", expected: "5f2c9e0b7a6d4c3e8f1a2b3c4d5e6f70", found: [] },
                    cname: { result: "ok", name: "app.example-agency.com", expected: "domains.mysaas.com", found: ["domains.mysaas.com"] },
                },
            },
            errors: [402],
        });
        this.describe("delete", `${base}/domain`, {
            summary: "Remove the custom domain of the active company",
            description: "Needs organization.update and TENANCY.CUSTOM_DOMAINS. The domain stops working at once and the sign-in page is /o/{slug}/sign-in again. It needs no plan feature, so a company that " +
                "lowered its plan can still remove it. The TXT value of the company stays the same if it comes back.",
            response: ORGANIZATION_BRANDING,
            responseExample: { ...example, custom_domain: { ...customDomain, domain: null, status: null, records: [] } },
        });
        this.describe("get", `${base}/public`, {
            summary: "PUBLIC: what a stranger sees of a white label company, by its slug",
            description: "Needs the API key, no JWT (it feeds the sign-in page /o/{slug}/sign-in before login). It answers only the name shown, the logo, the accent color and whether the brand of the SaaS " +
                "is hidden: never members, plan or state. The same 404 (reason not_found) answers a slug that does not exist, a closed company and a company whose plan does not include white label, " +
                "or TENANCY.ORG_BRANDING that is not white_label. Kept 30 seconds (Cache-Control: public, max-age=30).",
            query: { slug: { type: "string", description: "The slug of the company" } }, queryRequired: ["slug"],
            response: BRANDING_APPLIED, responseExample: appliedExample,
        });
        this.describe("get", `${base}/logo_file/:file`, {
            summary: "PUBLIC: the logo of a company as an image",
            description: "No API key and no JWT (an <img> sends none). file is the last part of logo.url (24 hexadecimal characters and the extension): the address changes with every new logo, " +
                "so it is kept an hour. 404 when the logo was removed or replaced, the company is closed, or its plan does not apply branding.",
            responseContentType: "image/png",
        });
    }
}

export default OrganizationBrandingRoutes;
