import { AppConfig } from "@TenshiJS/config/ConfigManager";
import { configuredOAuthProviders } from "@TenshiJS/oauth/OAuthConfig";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { CANCEL_REASONS } from "@TenshiJS/events/TenshiEvents";
import EmailService from "@TenshiJS/services/EmailServices/EmailService";
import { newsletterOn } from "@TenshiJS/privacy/NewsConsent";
import { availableHtmlTemplates } from "@TenshiJS/utils/htmlTemplateUtils";
import { activeLanguages } from "@TenshiJS/i18n/PersonLanguage";
import { allEmailDefinitions } from "@TenshiJS/services/EmailServices/EmailCatalog";
import { TwoFactorService } from "@TenshiJS/builtin/auth/services/TwoFactorService";
import { PROOF_CONTENT_TYPES } from "@TenshiJS/payments/ProofTypes";
import { setupProviders } from "@TenshiJS/payments/PaymentMethodService";

/*
    What the backend really offers, for a front end that has not signed in yet (GET /app/capabilities): it shows only the
    buttons that work. Every value comes from the configuration and from the modules that are on; it never has a secret, an
    address of the server or anything of a user. Public: it needs the API key, not a JWT.
*/

/** The answer of GET /app/capabilities. */
export interface Capabilities {
    /** POST /auth/register is open (AUTH.REGISTRATION_ENABLED) */
    registration: boolean;
    /** A new account must confirm its email before it can log in (AUTH.REQUIRE_EMAIL_CONFIRMATION) */
    require_email_confirmation: boolean;
    /** The forgot password flow can send its email (the email provider sends or saves emails) */
    password_recovery: boolean;
    /** The server can set up and check two-factor authentication (TWO_FACTOR.ENCRYPTION_KEY is set) */
    two_factor: boolean;
    /** The social login providers that are on and configured ("google", "github"...) */
    oauth_providers: string[];
    tenancy: "single" | "multi";
    /** The time zone of the dates people read (PLANS.TIMEZONE, live, an IANA name): also in a project without billing */
    timezone: string;
    /**
     * What kind of SaaS this backend is and which of its switches are on (spec 110): a web builds its menus and its sign-up from it.
     * shape: personal (single), team (multi), agency (multi with sub-accounts; reserved). The switches are the live ones of TENANCY.
     */
    saas: {
        shape: "personal" | "team" | "agency";
        /** After sign-up the web asks the company name and creates it (an invitation skips that step) */
        signup_creates_organization: boolean;
        /** Anyone may create a company of their own */
        users_can_create_organizations: boolean;
        /** The most companies one account may own (0 = no limit) */
        max_owned_organizations: number;
        /** The plan limit "members" counts active members and pending invitations */
        seats: boolean;
        /** Each company may edit the role templates and make its own roles */
        org_custom_roles: boolean;
        /** A company may add an existing account without an invitation (POST /organization_member/add); off by default */
        members_direct_add: boolean;
        /** What the platform super admin may do on a support visit inside a company (TENANCY.SUPPORT_ACCESS); "off" in single mode */
        support_access: "off" | "read" | "write";
        /** How long a support visit lasts at most, in minutes (TENANCY.SUPPORT_SESSION_MINUTES) */
        support_session_minutes: number;
        /** The branding of each company: "off", "basic" or "white_label" */
        org_branding: "off" | "basic" | "white_label";
        /** 2.1q: a company may open the app on its own domain (part of the white label) */
        custom_domains: boolean;
        /** Client workspaces under an agency company */
        sub_accounts: boolean;
        sub_account_billing: "parent" | "each";
    };
    /**
     * What a web needs to build the billing screens (null when the module billing is off): currency is the live PAYMENTS.CURRENCY, the one
     * currency of every plan price, pack of credits and amount coupon; timezone is the live PLANS.TIMEZONE, the one the
     * emails and the receipts write their dates with; trial_payment_method is the live
     * PLANS.TRIAL_PAYMENT_METHOD, "end" (the trial starts with no card) or "start" (the checkout saves a card first); renewal_notice_days is
     * PLANS.RENEWAL_NOTICE_DAYS (0 = no notice to pay the next period); paypal_renewal is PAYMENTS.PROVIDERS.PAYPAL.RENEWAL ("manual" or
     * "automatic") while PayPal is on, null when it is not; cancel_reasons are the reasons POST /me/subscription/cancel accepts (CANCEL_REASONS), in the
     * order the cancel form shows them: the one list, there is no other source; proof_max_bytes and proof_types are the limit and the kinds of
 * the receipt of a manual payment (PAYMENTS.PROOF_MAX_MB, live), so the web checks the file before it uploads it.
     */
    billing: {
        /** The one currency of the project (PAYMENTS.CURRENCY, ISO 4217): the forms of the admin show it and never offer another one */
        currency: string;
        /** The time zone of the billing dates (PLANS.TIMEZONE, an IANA name): a web writes them with it, not with the one of its server */
        timezone: string;
        trial_payment_method: "end" | "start"; renewal_notice_days: number; paypal_renewal: "manual" | "automatic" | null; cancel_reasons: string[];
        /** The largest receipt of a manual payment, in bytes (PAYMENTS.PROOF_MAX_MB * 1 MiB): the web checks the file before it uploads it */
        proof_max_bytes: number;
        /** The content types a receipt may have (png, jpeg, webp and pdf) */
        proof_types: string[];
        /** 2.1x: the payer can save payment methods (GET /me/payment_methods): a provider that is on can save one without charging */
        payment_methods: boolean;
        /** 2.1x: the wallets of Stripe the web may offer (Apple Pay, Google Pay): while Stripe is on and PAYMENTS.PROVIDERS.STRIPE.WALLETS is true; [] otherwise */
        wallets: Array<"apple_pay" | "google_pay">;
    } | null;
    /** PRIVACY.REQUIRED_CONSENTS: the consents the sign-up form asks, each at the version in force ([] = none) */
    required_consents: Array<{ type: string; version: string }>;
    /** The policy of the open sessions (AUTH.SESSIONS) */
    sessions: { max_per_user: number; on_limit: "close_oldest" | "refuse_new" };
    /** The module email is on: the emails of news, with their one-click unsubscribe and the switch of the profile */
    news_emails: boolean;
    /** EMAIL.NEWSLETTER.ENABLED (and the module email on): the sign-up shows the box of the news, and who never answered is asked once */
    newsletter: boolean;
    /** 2.2: the landing page may ask for an email (a demo, a waiting list): the module leads is on */
    leads: boolean;
    /** The active languages (PREFERENCES.LANGUAGES), the default first: the emails, notices and receipts, and what the language picker of the web offers */
    languages: string[];
    /** What a front end needs to build the screens of the notifications (no secret, no user data) */
    notifications: {
        /** NOTIFICATIONS.TYPES of the configuration: the types a notification accepts */
        types: string[];
        /** The emails of the catalog plus the HTML templates of the project: the values email_template accepts */
        email_templates: string[];
        /** The active languages: a template can have one version in each */
        languages: string[];
    };
}

/** How many seconds the answer is kept (the header Cache-Control of the route and the memory of the service). */
export const CAPABILITIES_CACHE_SECONDS = 5;

let cached: { at: number; value: Capabilities } | null = null;

/** Tests only: forget the answer kept in memory. */
export function resetCapabilitiesCacheForTests(): void {
    cached = null;
}

/** 2.1x: whether a payer can save payment methods, and the wallets of Stripe (only providers that are on and configured count). */
function savedMethodCapabilities(config: AppConfig): { payment_methods: boolean; wallets: Array<"apple_pay" | "google_pay"> } {
    if (!isModuleActive("payments")) return { payment_methods: false, wallets: [] };
    const providers = setupProviders();
    const wallets = providers.includes("stripe") && config.PAYMENTS.PROVIDERS.STRIPE?.WALLETS !== false;
    return { payment_methods: providers.length > 0, wallets: wallets ? ["apple_pay", "google_pay"] : [] };
}

/** The capabilities of [config] (not kept: see capabilities()). */
export function capabilitiesOf(config: AppConfig): Capabilities {
    return {
        registration: config.AUTH.REGISTRATION_ENABLED,
        require_email_confirmation: config.AUTH.REQUIRE_EMAIL_CONFIRMATION,
        // A "log" transporter (or a provider without its settings, which becomes "log") sends nothing: the flow could not work
        password_recovery: EmailService.getInstance().getTransporterName() !== "log",
        two_factor: TwoFactorService.isConfigured(),
        oauth_providers: configuredOAuthProviders(config.OAUTH).sort(),
        tenancy: isMultiTenant() ? "multi" : "single",
        timezone: config.PLANS.TIMEZONE,
        saas: {
            shape: !isMultiTenant() ? "personal" : config.TENANCY.SUB_ACCOUNTS ? "agency" : "team",
            signup_creates_organization: isMultiTenant() && config.TENANCY.SIGNUP_CREATES_ORGANIZATION,
            users_can_create_organizations: isMultiTenant() && config.TENANCY.USERS_CAN_CREATE_ORGANIZATIONS,
            max_owned_organizations: config.TENANCY.MAX_OWNED_ORGANIZATIONS,
            seats: isMultiTenant() && config.TENANCY.SEATS,
            org_custom_roles: isMultiTenant() && config.TENANCY.ORG_CUSTOM_ROLES,
            members_direct_add: isMultiTenant() && config.TENANCY.MEMBERS_DIRECT_ADD,
            support_access: isMultiTenant() ? config.TENANCY.SUPPORT_ACCESS : "off",
            support_session_minutes: config.TENANCY.SUPPORT_SESSION_MINUTES,
            org_branding: isMultiTenant() ? config.TENANCY.ORG_BRANDING : "off",
            custom_domains: isMultiTenant() && config.TENANCY.ORG_BRANDING === "white_label" && config.TENANCY.CUSTOM_DOMAINS,
            sub_accounts: isMultiTenant() && config.TENANCY.SUB_ACCOUNTS,
            sub_account_billing: config.TENANCY.SUB_ACCOUNT_BILLING === "each" ? "each" : "parent",
        },
        billing: isModuleActive("billing") ? {
            currency: config.PAYMENTS.CURRENCY,
            timezone: config.PLANS.TIMEZONE,
            trial_payment_method: config.PLANS.TRIAL_PAYMENT_METHOD,
            renewal_notice_days: config.PLANS.RENEWAL_NOTICE_DAYS,
            paypal_renewal: isModuleActive("payments") && config.PAYMENTS.PROVIDERS.PAYPAL?.ENABLED === true ? (config.PAYMENTS.PROVIDERS.PAYPAL.RENEWAL === "automatic" ? "automatic" : "manual") : null,
            cancel_reasons: [...CANCEL_REASONS],
            proof_max_bytes: Math.round(config.PAYMENTS.PROOF_MAX_MB * 1024 * 1024),
            proof_types: [...PROOF_CONTENT_TYPES],
            ...savedMethodCapabilities(config),
        } : null,
        required_consents: config.PRIVACY.REQUIRED_CONSENTS.map(item => ({ type: item.type, version: item.version })),
        sessions: { max_per_user: config.AUTH.SESSIONS.MAX_PER_USER, on_limit: config.AUTH.SESSIONS.ON_LIMIT },
        news_emails: isModuleActive("email"),
        newsletter: isModuleActive("email") && newsletterOn(config),
        leads: isModuleActive("leads"),
        languages: activeLanguages(),
        notifications: {
            types: [...config.NOTIFICATIONS.TYPES],
            email_templates: Array.from(new Set([...allEmailDefinitions().map(definition => definition.id), ...availableHtmlTemplates()])).sort(),
            languages: activeLanguages(),
        },
    };
}

/** The capabilities, kept CAPABILITIES_CACHE_SECONDS seconds (a configuration change shows up within them). */
export function capabilities(config: AppConfig, now: number = Date.now()): Capabilities {
    if (cached === null || now - cached.at >= CAPABILITIES_CACHE_SECONDS * 1000) {
        cached = { at: now, value: capabilitiesOf(config) };
    }
    return cached.value;
}