import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { Organization } from "@TenshiJS/entity/Organization";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { BrandingView, OrganizationBrandingService } from "@TenshiJS/builtin/organization/services/OrganizationBranding";
import { OrganizationDomainService, ownDomains } from "@TenshiJS/builtin/organization/services/OrganizationDomain";
import { activeOrganizationOf } from "@TenshiJS/builtin/organization/controllers/OrganizationController";
import { OrganizationRuleError } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";
import { parseBrandingChange, parseCustomDomain, parseLogoUpload, slugOfQuery } from "@TenshiJS/builtin/organization/validations/OrganizationBrandingValidations";
import { ORGANIZATION_RULES } from "@TenshiJS/builtin/organization/utils/OrganizationErrorRules";
import { planNameOf } from "@TenshiJS/billing/Plans";

/*
    The routes of the branding of the active company and of its custom domain (see OrganizationBrandingRoutes.ts and PublicDomainRoutes.ts).
    The public ones (the read by slug and by domain, the certificate, the file of the logo) do not use run(): they have no JWT, and they answer the same 404 for everything that cannot be shown.
*/
export default class OrganizationBrandingController extends ActionController {

    constructor(private readonly branding: OrganizationBrandingService = new OrganizationBrandingService(),
                private readonly domains: OrganizationDomainService = new OrganizationDomainService()) {
        super(Organization);
    }

    /** GET /organization/branding */
    async get(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) =>
            httpExec.successAction(await this.named(reqHandler, this.branding.read(activeOrganizationOf(jwt, "Organization"))), ConstMessagesJson.ORGANIZATION_BRANDING));
    }

    /** The [view] with the name of its plan in the language of the person (plan_name): a screen never shows the code of a plan. */
    private async named(reqHandler: RequestHandler, view: Promise<BrandingView>): Promise<BrandingView & { plan_name: string | null }> {
        const read = await view;
        return { ...read, plan_name: await planNameOf(read.plan, this.textLanguage(reqHandler)) };
    }

    /** PUT /organization/branding { display_name?, accent_color?, hide_powered_by?, slug? } */
    async update(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const change = parseBrandingChange(reqHandler.getRequest().body);
            const view = await this.named(reqHandler, this.branding.update(activeOrganizationOf(jwt, "Organization"), change, eventContextOf(reqHandler.getResponse())));
            return httpExec.successAction(view, ConstMessagesJson.ORGANIZATION_BRANDING_UPDATED);
        });
    }

    /** POST /organization/branding/logo { upload_id } */
    async setLogo(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            const uploadId = parseLogoUpload(reqHandler.getRequest().body);
            const view = await this.named(reqHandler, this.branding.setLogo(activeOrganizationOf(jwt, "Organization"), viewer.userId, uploadId, eventContextOf(reqHandler.getResponse())));
            return httpExec.successAction(view, ConstMessagesJson.ORGANIZATION_BRANDING_UPDATED);
        });
    }

    /** DELETE /organization/branding/logo */
    async removeLogo(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) =>
            httpExec.successAction(await this.named(reqHandler, this.branding.removeLogo(activeOrganizationOf(jwt, "Organization"), eventContextOf(reqHandler.getResponse()))),
                ConstMessagesJson.ORGANIZATION_BRANDING_UPDATED));
    }

    /** PUT /organization/branding/domain { domain } */
    async saveDomain(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const domain = parseCustomDomain(reqHandler.getRequest().body, ownDomains());
            const view = await this.named(reqHandler, this.domains.save(activeOrganizationOf(jwt, "Organization"), domain, eventContextOf(reqHandler.getResponse())));
            return httpExec.successAction(view, ConstMessagesJson.ORGANIZATION_DOMAIN_SAVED);
        });
    }

    /** POST /organization/branding/domain/verify: 200 in both cases, data.verified says which one */
    async verifyDomain(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const result = await this.domains.verify(activeOrganizationOf(jwt, "Organization"), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(result, result.verified ? ConstMessagesJson.ORGANIZATION_DOMAIN_VERIFIED : ConstMessagesJson.ORGANIZATION_DOMAIN_NOT_VERIFIED);
        });
    }

    /** DELETE /organization/branding/domain */
    async removeDomain(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) =>
            httpExec.successAction(await this.named(reqHandler, this.domains.remove(activeOrganizationOf(jwt, "Organization"), eventContextOf(reqHandler.getResponse()))),
                ConstMessagesJson.ORGANIZATION_DOMAIN_REMOVED));
    }

    /** GET /public/branding/by-domain?host=: no JWT; the same 404 for every domain that does not open a company now. */
    async publicByDomain(reqHandler: RequestHandler): Promise<any> {
        return this.publicAnswer(reqHandler, ConstMessagesJson.ORGANIZATION_BRANDING_PUBLIC, async () => {
            const host = reqHandler.getRequest().query?.host;
            return typeof host === "string" ? this.domains.publicByDomain(host) : null;
        });
    }

    /** GET /public/tls/allowed?domain=: no JWT; 200 when the domain opens a company now, the same 404 otherwise. */
    async tlsAllowed(reqHandler: RequestHandler): Promise<any> {
        return this.publicAnswer(reqHandler, ConstMessagesJson.TLS_ALLOWED, async () => {
            const domain = reqHandler.getRequest().query?.domain;
            return typeof domain === "string" && await this.domains.tlsAllowed(domain) ? { allowed: true } : null;
        });
    }

    /** A public read of a company: what [read] answers (it changes rarely: a browser or a proxy may keep it a moment); null is the same 404 for every reason. */
    private async publicAnswer(reqHandler: RequestHandler, message: string, read: () => Promise<object | null>): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        try {
            const data = await read();
            if (data === null) throw new OrganizationRuleError("not_found", "The organization does not exist");
            reqHandler.getResponse().setHeader("Cache-Control", "public, max-age=30");
            return httpExec.successAction(data, message);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    /** GET /organization/branding/public?slug=: no JWT; the same 404 for a slug that does not exist, a closed company and a company without white label. */
    async publicRead(reqHandler: RequestHandler): Promise<any> {
        return this.publicAnswer(reqHandler, ConstMessagesJson.ORGANIZATION_BRANDING_PUBLIC, async () => {
            const slug = slugOfQuery(reqHandler.getRequest().query?.slug);
            return slug === null ? null : this.branding.publicBySlug(slug);
        });
    }

    /** GET /organization/branding/logo_file/:file: the logo as an image; no JWT and no API key (an <img> sends neither). */
    async publicLogo(reqHandler: RequestHandler): Promise<any> {
        const res = reqHandler.getResponse();
        try {
            const logo = await this.branding.publicLogo(String(reqHandler.getRequest().params?.file ?? ""));
            if (logo === null) throw new OrganizationRuleError("not_found", "The logo does not exist");
            res.setHeader("Content-Type", logo.contentType);
            // The address changes with every new logo, so it can be kept; nosniff: it is shown only as the image it is
            res.setHeader("Cache-Control", "public, max-age=3600");
            res.setHeader("X-Content-Type-Options", "nosniff");
            logo.stream.pipe(res);
            return undefined;
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        return this.answerRules(reqHandler, error, ORGANIZATION_RULES);
    }
}
