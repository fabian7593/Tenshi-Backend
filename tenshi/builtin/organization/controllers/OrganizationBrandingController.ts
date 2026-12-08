import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { Organization } from "@TenshiJS/entity/Organization";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { OrganizationBrandingService } from "@TenshiJS/builtin/organization/services/OrganizationBranding";
import { activeOrganizationOf } from "@TenshiJS/builtin/organization/controllers/OrganizationController";
import { OrganizationRuleError } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";
import { parseBrandingChange, parseLogoUpload, slugOfQuery } from "@TenshiJS/builtin/organization/validations/OrganizationBrandingValidations";
import { ORGANIZATION_RULES } from "@TenshiJS/builtin/organization/utils/OrganizationErrorRules";

/*
    The routes of the branding of the active company (see OrganizationBrandingRoutes.ts). The three that are public (the read by slug and
    the file of the logo) do not use run(): they have no JWT, and they answer the same 404 for everything that cannot be shown.
*/
export default class OrganizationBrandingController extends ActionController {

    constructor(private readonly branding: OrganizationBrandingService = new OrganizationBrandingService()) {
        super(Organization);
    }

    /** GET /organization/branding */
    async get(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) =>
            httpExec.successAction(await this.branding.read(activeOrganizationOf(jwt, "Organization")), ConstMessagesJson.ORGANIZATION_BRANDING));
    }

    /** PUT /organization/branding { display_name?, accent_color?, hide_powered_by?, slug? } */
    async update(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const change = parseBrandingChange(reqHandler.getRequest().body);
            const view = await this.branding.update(activeOrganizationOf(jwt, "Organization"), change, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(view, ConstMessagesJson.ORGANIZATION_BRANDING_UPDATED);
        });
    }

    /** POST /organization/branding/logo { upload_id } */
    async setLogo(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            const uploadId = parseLogoUpload(reqHandler.getRequest().body);
            const view = await this.branding.setLogo(activeOrganizationOf(jwt, "Organization"), viewer.userId, uploadId, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(view, ConstMessagesJson.ORGANIZATION_BRANDING_UPDATED);
        });
    }

    /** DELETE /organization/branding/logo */
    async removeLogo(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) =>
            httpExec.successAction(await this.branding.removeLogo(activeOrganizationOf(jwt, "Organization"), eventContextOf(reqHandler.getResponse())),
                ConstMessagesJson.ORGANIZATION_BRANDING_UPDATED));
    }

    /** GET /organization/branding/public?slug=: no JWT; the same 404 for a slug that does not exist, a closed company and a company without white label. */
    async publicRead(reqHandler: RequestHandler): Promise<any> {
        const res = reqHandler.getResponse();
        const httpExec = this.httpExec(reqHandler);
        try {
            const slug = slugOfQuery(reqHandler.getRequest().query?.slug);
            const applied = slug === null ? null : await this.branding.publicBySlug(slug);
            if (applied === null) throw new OrganizationRuleError("not_found", "The organization does not exist");
            // Anybody may read it, and it changes rarely: a browser or a proxy may keep it for a moment
            res.setHeader("Cache-Control", "public, max-age=30");
            return httpExec.successAction(applied, ConstMessagesJson.ORGANIZATION_BRANDING_PUBLIC);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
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
