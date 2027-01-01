import { Request, Response, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import CapabilitiesController from "@TenshiJS/builtin/auth/controllers/CapabilitiesController";

/**
 * GET /app/capabilities: what the backend offers (registration, confirmation of the email, password recovery, 2FA, the social
 * login providers, tenancy, the policy of sessions, news emails and the languages), for the screens that show before the sign-in.
 * Public (the API key is needed, a JWT is not: see SECURITY_ROUTES_WITHOUT_JWT) and kept for a few seconds.
 */
class CapabilitiesRoutes extends GenericRoutes {
    constructor() {
        super(new CapabilitiesController(), "/app");
    }

    protected initializeRoutes() {
        this.router.get(`${this.getRouterName()}/capabilities`, async (req: Request, res: Response) => {
            const handler = new RequestHandlerBuilder(res, req).setMethod("capabilities").build();
            (this.getController() as CapabilitiesController).get(handler);
        });

        this.describe("get", `${this.getRouterName()}/capabilities`, {
            summary: "What the backend offers (before the sign-in)",
            description: "Public: it needs the API key but no JWT. Every value comes from the configuration and the modules that are on, so a front end can show only what works: " +
                "registration (AUTH.REGISTRATION_ENABLED), require_email_confirmation (AUTH.REQUIRE_EMAIL_CONFIRMATION), password_recovery (the email provider sends or saves emails), " +
                "two_factor (TWO_FACTOR.ENCRYPTION_KEY is set), oauth_providers (the providers that are on and configured), tenancy (\"single\" or \"multi\"), timezone (the time zone of the dates people read), " +
                "billing (null when the module billing is off, otherwise currency: the one currency of every price, pack and amount coupon, timezone: the time zone of the billing dates, trial_payment_method: \"end\" or \"start\", renewal_notice_days, paypal_renewal, cancel_reasons, proof_max_bytes and proof_types: the limit and the kinds of the receipt of a manual payment), required_consents (PRIVACY.REQUIRED_CONSENTS), sessions (AUTH.SESSIONS), news_emails (the module email is on), newsletter (EMAIL.NEWSLETTER.ENABLED: the sign-up shows the box of the news, and who never answered is asked once) and languages (the languages of the emails). It never has a secret, an address of the server or data of a user. " +
                "It is kept for 5 seconds (Cache-Control: public, max-age=5).",
            response: {
                type: "object",
                properties: {
                    registration: { type: "boolean" }, require_email_confirmation: { type: "boolean" }, password_recovery: { type: "boolean" },
                    two_factor: { type: "boolean" }, oauth_providers: { type: "array", items: { type: "string" } },
                    tenancy: { type: "string", enum: ["single", "multi"] },
                    timezone: { type: "string", description: "The time zone of the dates people read (PLANS.TIMEZONE), an IANA name: a web writes them with it, not with the one of its server" },
                    saas: {
                        type: "object",
                        description: "What kind of SaaS this is and the live switches of TENANCY (spec 110). Turning a switch off keeps the data.",
                        required: ["shape", "signup_creates_organization", "users_can_create_organizations", "max_owned_organizations", "seats", "org_custom_roles", "members_direct_add", "support_access", "support_session_minutes", "org_branding", "custom_domains", "sub_accounts", "sub_account_billing"],
                        properties: {
                            shape: { type: "string", enum: ["personal", "team", "agency"] },
                            signup_creates_organization: { type: "boolean", description: "After sign-up the web asks the company name and creates it (an invitation skips the step)" },
                            users_can_create_organizations: { type: "boolean" },
                            max_owned_organizations: { type: "integer", description: "0 = no limit" },
                            seats: { type: "boolean", description: "The plan limit members counts active members and pending invitations" },
                            org_custom_roles: { type: "boolean", description: "Each company may edit role templates and make its own roles" },
                            members_direct_add: { type: "boolean", description: "POST /organization_member/add works (the company adds an existing account without an invitation); false = it answers 404 and people join by invitation" },
                            support_access: { type: "string", enum: ["off", "read", "write"], description: "What the platform super admin may do on a support visit inside a company (POST /organization/support_session): off = the support routes answer 404, read = it sees and changes nothing, write = it acts like the owner except handing the company over and closing it. Always off in single mode" },
                            support_session_minutes: { type: "integer", description: "How long a support visit lasts at most, in minutes (TENANCY.SUPPORT_SESSION_MINUTES): after it the visit ends on its own" },
                            org_branding: { type: "string", enum: ["off", "basic", "white_label"], description: "Company branding (2.1l.1): off = no routes (404 branding_off); basic = logo, accent color and display name of each company; white_label = basic plus hiding the brand of the SaaS, a sign-in page per company and its sender name. Always off in single mode. This is what the app offers: whether the plan of the active company includes it (plan features branding and white_label) is in GET /organization/branding (level, features) and GET /me/context (branding is null when it does not apply)" },
                            custom_domains: { type: "boolean", description: "A company may open the app on a domain of its own (2.1q, TENANCY.CUSTOM_DOMAINS): part of the white label, so false unless org_branding is white_label. Whether the plan of the active company includes it (plan feature custom_domain) is in GET /organization/branding (custom_domain)" },
                            sub_accounts: { type: "boolean", description: "Agency shape (2.1l.2): an agency company creates client workspaces, gives its team access to them with rules, and may hand a workspace over to its client. false = nothing of it exists (its routes answer 404 sub_accounts_off). Always false in single mode" },
                            sub_account_billing: { type: "string", enum: ["parent", "each"], description: "Who pays for the client workspaces (TENANCY.SUB_ACCOUNT_BILLING): parent = the subscription of the agency covers them (plan limit client_workspaces); each = every workspace has its own subscription. Only matters when sub_accounts is true" },
                        },
                    },
                    billing: {
                        type: ["object", "null"],
                        required: ["currency", "timezone"],
                        description: "null when the module billing is off. trial_payment_method is the live PLANS.TRIAL_PAYMENT_METHOD: \"end\" = the free trial starts with no card and the owner adds one before it ends; \"start\" = the checkout saves a payment method first (nothing is charged) and the trial starts when it is saved. renewal_notice_days is the live PLANS.RENEWAL_NOTICE_DAYS (days before the end of a period when an owner that pays by hand is told to pay; 0 = no notice). paypal_renewal is the live PAYMENTS.PROVIDERS.PAYPAL.RENEWAL while PayPal is on: \"manual\" = PayPal charges one payment at a time and the customer pays each period; \"automatic\" = a PayPal subscription charges each period; null = PayPal is off",
                        properties: {
                            currency: { type: "string", pattern: "^[A-Z]{3}$", description: "The one currency of the project (PAYMENTS.CURRENCY, live), ISO 4217 such as USD: every plan price, pack of credits and amount coupon is in it. The forms of the admin show it and never offer another one" },
                            timezone: { type: "string", description: "The time zone of the billing dates (PLANS.TIMEZONE, live), an IANA name such as America/Costa_Rica. The emails and the receipts write their dates with it: write current_period_end, trial_ends_at and the others with it too, so the same period does not end on two different days" },
                            trial_payment_method: { type: "string", enum: ["end", "start"] },
                            renewal_notice_days: { type: "integer", minimum: 0 },
                            paypal_renewal: { type: ["string", "null"], enum: ["manual", "automatic", null], description: "manual, automatic, or null when PayPal is off" },
                            proof_max_bytes: { type: "integer", minimum: 1, description: "The largest receipt POST /me/payments/{id}/proof accepts, in bytes: PAYMENTS.PROOF_MAX_MB times 1 MiB (live). The web checks the file against it before it uploads it" },
                            proof_types: { type: "array", items: { type: "string", enum: ["image/png", "image/jpeg", "image/webp", "application/pdf"] }, description: "The content types a receipt may have" },
                            cancel_reasons: { type: "array", items: { type: "string" }, description: "The reasons POST /me/subscription/cancel accepts in reason (the cancel form offers them in this order): too_expensive, missing_features, not_using, switching, other. The only list: the web does not keep its own" },
                            payment_methods: { type: "boolean", description: "2.1x: the payer can save payment methods (GET /me/payment_methods, principal and backup): the module payments is on and a provider that can save one without charging (Stripe, Tilopay, fake) is on and configured" },
                            wallets: { type: "array", items: { type: "string", enum: ["apple_pay", "google_pay"] },
                                       description: "2.1x: the wallets the Stripe Payment Element and Express Checkout Element may offer: [\"apple_pay\", \"google_pay\"] while Stripe is on and PAYMENTS.PROVIDERS.STRIPE.WALLETS is true (default); [] otherwise. The browser and the domain decide whether each one shows (HTTPS, a registered domain: npm run tenshi -- payments stripe-domain <host>)" },
                        },
                    },
                    required_consents: {
                        type: "array",
                        description: "PRIVACY.REQUIRED_CONSENTS: the consents the sign-up form must ask (a checkbox each, with its link to the text) and send in POST /auth/register consents, each at this version. [] when the project asks none. After a new version of a text, GET /me/context consents_missing tells who must accept again",
                        items: { type: "object", required: ["type", "version"], properties: { type: { type: "string" }, version: { type: "string" } } },
                    },
                    sessions: { type: "object", properties: { max_per_user: { type: "integer", description: "0 = no limit" }, on_limit: { type: "string", enum: ["close_oldest", "refuse_new"] } } },
                    news_emails: { type: "boolean" }, newsletter: { type: "boolean" }, leads: { type: "boolean" }, languages: { type: "array", items: { type: "string" } },
                    notifications: {
                        type: "object",
                        description: "What a front end needs for the screens of the notifications",
                        properties: {
                            types: { type: "array", items: { type: "string" }, description: "NOTIFICATIONS.TYPES: the types a notification accepts" },
                            email_templates: { type: "array", items: { type: "string" }, description: "The emails of the catalog and the HTML templates of the project: the values of email_template" },
                            languages: { type: "array", items: { type: "string" }, description: "The languages the server has texts for" },
                        },
                    },
                },
            },
            responseExample: {
                registration: true, require_email_confirmation: true, password_recovery: true, two_factor: true,
                oauth_providers: ["github", "google"], tenancy: "single", timezone: "America/Costa_Rica",
                saas: { shape: "personal", signup_creates_organization: false, users_can_create_organizations: false, max_owned_organizations: 5, seats: false, org_custom_roles: false, members_direct_add: false, support_access: "off", support_session_minutes: 60, org_branding: "off", custom_domains: false, sub_accounts: false, sub_account_billing: "parent" },
                billing: { currency: "USD", timezone: "America/Costa_Rica", trial_payment_method: "end", renewal_notice_days: 7, paypal_renewal: "manual", cancel_reasons: ["too_expensive", "missing_features", "not_using", "switching", "other"], proof_max_bytes: 5242880, proof_types: ["image/png", "image/jpeg", "image/webp", "application/pdf"], payment_methods: true, wallets: ["apple_pay", "google_pay"] },
                required_consents: [{ type: "terms", version: "2026-01" }, { type: "privacy", version: "2026-01" }],
                sessions: { max_per_user: 0, on_limit: "close_oldest" },
                news_emails: true, newsletter: true, leads: false, languages: ["en", "es", "pt-BR", "zh-CN", "ja"],
                notifications: { types: ["GENERAL", "SYSTEM", "SECURITY", "BILLING"], email_templates: ["activeAccountPage", "confirmAccount"], languages: ["en", "es", "pt-BR", "zh-CN", "ja"] },
            },
        });
    }
}

export default CapabilitiesRoutes;