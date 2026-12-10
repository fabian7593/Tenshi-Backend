import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import OrganizationBrandingController from "@TenshiJS/builtin/organization/controllers/OrganizationBrandingController";
import { BRANDING_BY_DOMAIN, TLS_ALLOWED } from "@TenshiJS/builtin/organization/OrganizationSchemas";

/**
 * What the front end asks about a custom domain before anybody signs in (2.1q, TENANCY.CUSTOM_DOMAINS). PUBLIC: the API key, no JWT. Both
 * answer the same 404 for a domain that does not exist, is not proved, or belongs to a company that is not active or whose plan or switch
 * does not apply it.
 *
 *   GET /public/branding/by-domain?host=   the brand of the company of that domain, its slug and its id
 *   GET /public/tls/allowed?domain=        200 = the proxy may get an HTTPS certificate for it (the "ask" of Caddy)
 */
class PublicDomainRoutes extends GenericRoutes {

    constructor() {
        super(new OrganizationBrandingController(), "/public");
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as OrganizationBrandingController;
        const handler = (req: Request, res: Response, method: string): RequestHandler => new RequestHandlerBuilder(res, req).setMethod(method).build();

        this.router.get(`${base}/branding/by-domain`, (req: Request, res: Response) => controller().publicByDomain(handler(req, res, "getPublicBrandingByDomain")));
        this.router.get(`${base}/tls/allowed`, (req: Request, res: Response) => controller().tlsAllowed(handler(req, res, "isTlsAllowed")));

        this.describe("get", `${base}/branding/by-domain`, {
            summary: "PUBLIC: what a stranger sees of a company, by its custom domain",
            description: "Needs the API key, no JWT: the front end asks it when a request arrives at a host that is not its own. The same answer as GET /organization/branding/public, plus the slug and organization_id. " +
                "organization_id is for the server of the front end; do not print it in a public page. The companies of a signed person that open at the host: GET /me/organizations/by-domain. " +
                "The same 404 (reason not_found) answers a domain nobody has, one that is pending or failed, a company that is not active, a plan without white_label and custom_domain, and " +
                "TENANCY.CUSTOM_DOMAINS off. A port in host is ignored. Kept 30 seconds (Cache-Control: public, max-age=30).",
            query: { host: { type: "string", description: "The host of the request (app.acme.com)" } }, queryRequired: ["host"],
            response: BRANDING_BY_DOMAIN,
            responseExample: { display_name: "Example", logo_url: "/organization/branding/logo_file/3f9a1c5e7b2d4a6c8e0f1a2b.png", accent_color: "#0369a1", hide_powered_by: true, slug: "example",
                               organization_id: "0e6c1f0a-5b1d-4c0e-8f2a-9b3d4c5e6f70" },
        });
        this.describe("get", `${base}/tls/allowed`, {
            summary: "PUBLIC: whether a custom domain may get an HTTPS certificate",
            description: "Needs the API key, no JWT. 200 when the domain is verified and applies now, 404 otherwise. A proxy that issues certificates on demand asks it before each new one, so nobody makes it ask " +
                "for certificates of names that are not of a customer. The ask of Caddy sends no API key: DEPLOYMENT.md has the Caddyfile that adds it. " +
                "Kept 30 seconds (Cache-Control: public, max-age=30).",
            query: { domain: { type: "string", description: "The name the certificate is for (app.acme.com)" } }, queryRequired: ["domain"],
            response: TLS_ALLOWED, responseExample: { allowed: true },
        });
    }
}

export default PublicDomainRoutes;
