import { randomBytes } from "crypto";
import { Readable } from "stream";
import { config } from "@TenshiJS/index";
import { CustomDomainStatus, Organization } from "@TenshiJS/entity/Organization";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { fieldError } from "@TenshiJS/errors/FieldErrors";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { isFeatureEnabled } from "@TenshiJS/features/FeatureFlags";
import { getPlan, isPurchasable, planCatalog } from "@TenshiJS/billing/Plans";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { getFileStorage } from "@TenshiJS/services/FileStorage/FileStorageFactory";
import { insertLogBackend } from "@TenshiJS/utils/logsUtils";
import { UploadRepository } from "@TenshiJS/uploads/UploadRepository";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { agencyEnabled } from "@TenshiJS/tenancy/AgencyAccess";
import { ACCENT_MIN_CONTRAST, AccentContrast, BRANDING_BACKGROUNDS, ON_ACCENT_MIN_CONTRAST, accentContrast } from "@TenshiJS/tenancy/BrandingContrast";
import { IMAGE_CONTENT_TYPES, imageInfoOf } from "@TenshiJS/tenancy/ImageInfo";
import { SLUG_MAX, SLUG_MIN, stableSlugFor } from "@TenshiJS/tenancy/OrgSlug";
import { DomainRecord, domainRecords } from "@TenshiJS/tenancy/CustomDomain";
import { OrganizationRepository } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";
import { OrganizationRuleError, organizationRule } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";
import { BrandingChange } from "@TenshiJS/builtin/organization/validations/OrganizationBrandingValidations";
import { planOf } from "@TenshiJS/builtin/organization/services/OrganizationSeats";

/*
    The branding of a company (TENANCY.ORG_BRANDING, spec 110 section 6; multi-tenant only).

    The switch says what the app offers: off | basic | white_label. The plan says what each company gets: the plan feature
    "branding" (basic) and "white_label" (basic and white label). The level of a company is what both allow together:

        switch off                                          none
        switch basic                  plan has branding     basic        (else none)
        switch white_label            plan has white_label  white_label
                                      plan has branding     basic        (else none)

    The agency shape (2.1l.2): with white label, the brand of an agency covers its client workspaces (the ones it still owns). The brand is
    RESOLVED AT READ TIME from the row of the agency: nothing of it is copied into a workspace (never its logo key: the file of a logo is
    deleted when the agency replaces it). A logo of the workspace itself is optional and wins when it has one.

    The custom domain (2.1q) is part of the white label, with a switch (TENANCY.CUSTOM_DOMAINS) and a plan feature (custom_domain) of its own:
    here is what it shows and when it applies; OrganizationDomain.ts saves it, proves it and checks it every day.

    Without the module billing there are no plans: the switch alone decides. What a company saved is always kept; a level that is
    lower than the one it was saved with only stops applying it (nothing is erased), and bringing the level back applies it again.
*/

export type BrandingMode = "off" | "basic" | "white_label";
export type BrandingLevel = "none" | "basic" | "white_label";

/** How long another company waits before it may take a slug a company gave up. */
export const BRANDING_SLUG_WAIT_DAYS = 90;

/** What a logo must be. The type is read from the bytes, never from the name. */
export const LOGO_LIMITS = Object.freeze({
    max_bytes: 512 * 1024,
    min_pixels: 64,
    max_pixels: 2048,
    content_types: Object.values(IMAGE_CONTENT_TYPES),
});

const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

/** The file of a public logo address: 24 hex characters and the extension. */
export const LOGO_FILE = /^[a-f0-9]{24}\.(png|jpg|webp)$/;

/** The accent does not reach the contrast of WCAG AA: [contrast] says which theme fails and why. */
export class BrandingContrastError extends OrganizationRuleError {
    constructor(public readonly contrast: AccentContrast) {
        super("low_contrast", "The accent color does not have enough contrast (WCAG AA): see data.details");
        this.withFields(fieldError("accent_color", "invalid", { reason: "low_contrast" }));
    }
}

/** The features of a plan the brand of a company needs. */
export type BrandingFeature = "branding" | "white_label" | "custom_domain";

/** The plan of the company does not include [feature]. */
export class BrandingPlanError extends OrganizationRuleError {
    constructor(public readonly feature: BrandingFeature, public readonly plan: string | null, public readonly upgradeAvailable: boolean) {
        super("feature_not_in_plan", `The plan "${plan ?? ""}" does not include ${feature}: move to a plan that does`);
    }
}

/** Another company gave the slug up not long ago. */
export class SlugWaitError extends OrganizationRuleError {
    constructor(public readonly availableAt: Date) {
        super("slug_retired", "Another company used that slug not long ago and it is not free yet: choose another");
        this.withFields(fieldError("slug", "duplicate", { reason: "retired" }));
    }
}

/** What the switch and the plan give a company. */
export interface BrandingAccess {
    mode: BrandingMode;
    level: BrandingLevel;
    plan: string | null;
    features: Record<BrandingFeature, boolean>;
}

/** The mode of the switch, "off" when the app is not multi-tenant. */
export function brandingMode(): BrandingMode {
    return isMultiTenant() ? config.TENANCY.ORG_BRANDING : "off";
}

/** The level of [organizationId] now (see the table at the top). */
export async function brandingAccessOf(organizationId: string): Promise<BrandingAccess> {
    const mode = brandingMode();
    if (mode === "off") return { mode, level: "none", plan: null, features: { branding: false, white_label: false, custom_domain: false } };
    let plan: string | null = null;
    let branding = true;
    let whiteLabel = true;
    let customDomain = true;
    if (isModuleActive("billing")) {
        plan = await planOf(organizationId);
        // The plan is read first: it refreshes the cache of the plans, where the features are
        await getPlan(plan);
        branding = isFeatureEnabled("branding", null, plan);
        whiteLabel = isFeatureEnabled("white_label", null, plan);
        customDomain = isFeatureEnabled("custom_domain", null, plan);
    }
    const level: BrandingLevel = mode === "white_label" && whiteLabel ? "white_label" : branding ? "basic" : "none";
    return { mode, level, plan, features: { branding, white_label: whiteLabel, custom_domain: customDomain } };
}

/** Whether the app offers custom domains (TENANCY.CUSTOM_DOMAINS, part of the white label). */
export function customDomainsOn(): boolean {
    return brandingMode() === "white_label" && config.TENANCY.CUSTOM_DOMAINS === true;
}

/**
 * The agency the client workspace [row] takes its brand from: the one it still belongs to (not handed over), with the agency shape on and the
 * switch white_label. null: it uses its own. Whether that agency has white label itself is for the caller (providerOf, companyAt).
 */
export function brandAgencyIdOf(row: Pick<Organization, "parent_id" | "transferred_at">): string | null {
    if (!agencyEnabled() || brandingMode() !== "white_label") return null;
    return row.parent_id && (row.transferred_at === null || row.transferred_at === undefined) ? String(row.parent_id) : null;
}

/** Whether the custom domain of [row] opens the app now: proved, of a company that works, and allowed by the switch and the plan ([access]). */
export function domainApplies(row: Organization, access: BrandingAccess): boolean {
    return customDomainsOn() && access.level === "white_label" && access.features.custom_domain && row.custom_domain !== null && row.custom_domain_status === "verified" &&
        row.status === "active" && (row.paused_at === null || row.paused_at === undefined);
}

/** What the answers show of the custom domain of a company. */
export interface CustomDomainView {
    /** The app offers it (TENANCY.CUSTOM_DOMAINS) */
    enabled: boolean;
    /** The plan of the company includes it */
    included: boolean;
    domain: string | null;
    status: CustomDomainStatus | null;
    /** It opens the app now */
    applied: boolean;
    url: string | null;
    /** The name the CNAME points to (null with the switch off) */
    target: string | null;
    /** The DNS records the customer creates (empty without a domain) */
    records: DomainRecord[];
    verified_at: string | null;
    checked_at: string | null;
    /** How many daily checks in a row did not find the TXT record */
    failed_checks: number;
}

const isoOf = (date: Date | string | null | undefined): string | null => (date === null || date === undefined ? null : new Date(date).toISOString());

/** The custom domain of [row] as the answers show it. */
export function customDomainView(row: Organization, access: BrandingAccess): CustomDomainView {
    const applied = domainApplies(row, access);
    const target = config.TENANCY.CUSTOM_DOMAIN_TARGET;
    return {
        enabled: customDomainsOn(),
        included: access.level === "white_label" && access.features.custom_domain,
        domain: row.custom_domain ?? null,
        status: row.custom_domain ? row.custom_domain_status ?? null : null,
        applied,
        url: applied ? `https://${row.custom_domain}` : null,
        target: customDomainsOn() ? target : null,
        records: row.custom_domain && customDomainsOn() ? domainRecords(row.custom_domain, row.custom_domain_token ?? "", target) : [],
        verified_at: row.custom_domain ? isoOf(row.custom_domain_verified_at) : null,
        checked_at: row.custom_domain ? isoOf(row.custom_domain_checked_at) : null,
        failed_checks: Number(row.custom_domain_failures ?? 0),
    };
}

/** Whether another plan for sale includes [feature] (then the answer can offer a change of plan). */
export async function upgradeAvailableFor(feature: BrandingFeature, current: string | null): Promise<boolean> {
    if (!isModuleActive("billing")) return false;
    return (await planCatalog()).plans.some(plan => plan.code !== current && isPurchasable(plan) && plan.features.includes(feature));
}

/** What a member sees: the branding that is applied (GET /me/context, the public read). */
export interface AppliedBranding {
    display_name: string;
    logo_url: string | null;
    accent_color: string | null;
    hide_powered_by: boolean;
}

/** The address of the logo (public: the random part is the only thing that names it). */
export function logoUrlOf(row: Pick<Organization, "logo_storage_key">): string | null {
    const key = row.logo_storage_key;
    return key ? `/organization/branding/logo_file/${key.replace(/^organization-logos\//, "")}` : null;
}

/** The saved branding of [row] as it is applied at [level]. */
export function appliedBranding(row: Organization, level: BrandingLevel): AppliedBranding | null {
    if (level === "none") return null;
    return {
        display_name: row.display_name ?? row.name,
        logo_url: logoUrlOf(row),
        accent_color: row.accent_color ?? null,
        // Hiding the brand of the SaaS is white label only
        hide_powered_by: level === "white_label" && row.hide_powered_by === true,
    };
}

const notFound = () => new OrganizationRuleError("not_found", "The organization does not exist");

/** Deletes a logo file nobody uses any more. It never fails the request: a file that could not go is logged to delete it by hand. */
async function deleteLogoFile(key: string): Promise<void> {
    try {
        await getFileStorage().delete(key);
    } catch (error: any) {
        await insertLogBackend("logo", "OrganizationBranding",
            `A logo file no company uses could not be deleted (key ${key}): ${String(error?.message ?? error)}. Delete it by hand.`,
            500, "ERROR", null, null);
    }
}

/** What GET /organization/branding answers (and every change). */
export interface BrandingView {
    mode: BrandingMode;
    level: BrandingLevel;
    applied: boolean;
    plan: string | null;
    features: Record<BrandingFeature, boolean>;
    name: string;
    display_name: string | null;
    accent_color: string | null;
    hide_powered_by: boolean;
    slug: string | null;
    logo: { url: string; content_type: string; width: number; height: number } | null;
    on_accent: { color: string; ratio: number } | null;
    custom_domain: CustomDomainView;
    limits: {
        logo: { max_bytes: number; min_pixels: number; max_pixels: number; content_types: string[] };
        slug: { min_length: number; max_length: number; wait_days: number };
        accent: { min_contrast: number; on_accent_min_contrast: number; light_background: string; dark_background: string };
    };
    logo_uploads_available: boolean;
}

export class OrganizationBrandingService {

    constructor(private readonly organizations: OrganizationRepository = new OrganizationRepository(),
                private readonly uploads: UploadRepository = new UploadRepository()) {}

    /** The row of the company while it is not closed (a missing or deleted one is a 404, a closed one a 409). */
    async liveRow(id: string): Promise<Organization> {
        const row = await this.organizations.findBranding(id);
        if (row === null) throw notFound();
        if (row.status === "closed") throw organizationRule("organization_closed", ConstMessagesJson.ORGANIZATION_IS_CLOSED);
        return row;
    }

    /** The switch is on and the plan includes the feature, or the rule error that says which one is missing. */
    async requireLevel(id: string, needed: "basic" | "white_label"): Promise<BrandingAccess> {
        const access = await brandingAccessOf(id);
        if (access.mode === "off") throw new OrganizationRuleError("branding_off", "Company branding is turned off (TENANCY.ORG_BRANDING)");
        if (needed === "white_label" && access.mode !== "white_label") {
            throw new OrganizationRuleError("white_label_off", "White label is turned off (TENANCY.ORG_BRANDING is not white_label)");
        }
        const feature = needed === "white_label" ? "white_label" : "branding";
        const ok = needed === "white_label" ? access.level === "white_label" : access.level !== "none";
        if (!ok) throw new BrandingPlanError(feature, access.plan, await upgradeAvailableFor(feature, access.plan));
        return access;
    }

    /** GET /organization/branding: what the company saved, what applies now and the limits (404 branding_off with the switch off). */
    async read(organizationId: string): Promise<BrandingView> {
        const access = await brandingAccessOf(organizationId);
        if (access.mode === "off") throw new OrganizationRuleError("branding_off", "Company branding is turned off (TENANCY.ORG_BRANDING)");
        return this.viewOf(await this.liveRow(organizationId), access);
    }

    private viewOf(row: Organization, access: BrandingAccess): BrandingView {
        const url = logoUrlOf(row);
        const onAccent = row.accent_color ? accentContrast(row.accent_color).on_accent : null;
        return {
            mode: access.mode,
            level: access.level,
            applied: access.level !== "none",
            plan: access.plan,
            features: access.features,
            name: row.name,
            display_name: row.display_name ?? null,
            accent_color: row.accent_color ?? null,
            hide_powered_by: row.hide_powered_by === true,
            slug: row.slug ?? null,
            logo: url === null ? null : { url, content_type: String(row.logo_content_type), width: Number(row.logo_width), height: Number(row.logo_height) },
            on_accent: onAccent === null ? null : { color: onAccent.color, ratio: onAccent.ratio },
            custom_domain: customDomainView(row, access),
            limits: {
                logo: { ...LOGO_LIMITS, content_types: [...LOGO_LIMITS.content_types] },
                slug: { min_length: SLUG_MIN, max_length: SLUG_MAX, wait_days: BRANDING_SLUG_WAIT_DAYS },
                accent: { min_contrast: ACCENT_MIN_CONTRAST, on_accent_min_contrast: ON_ACCENT_MIN_CONTRAST, light_background: BRANDING_BACKGROUNDS.light, dark_background: BRANDING_BACKGROUNDS.dark },
            },
            logo_uploads_available: isModuleActive("uploads"),
        };
    }

    /**
     * PUT /organization/branding: the name shown, the accent color (checked for contrast), and, with white label, hiding the
     * brand of the SaaS and the slug. A field that is not sent stays; null clears display_name and accent_color.
     */
    async update(organizationId: string, change: BrandingChange, context: EventContext): Promise<BrandingView> {
        const needsWhiteLabel = change.slug !== undefined || change.hidePoweredBy !== undefined;
        const access = await this.requireLevel(organizationId, needsWhiteLabel ? "white_label" : "basic");
        if (change.accentColor) {
            const contrast = accentContrast(change.accentColor);
            if (!contrast.ok) throw new BrandingContrastError(contrast);
        }
        await withTransaction(async () => {
            const row = await this.organizations.lockOrganization(organizationId);
            if (row === null) throw notFound();
            if (row.status === "closed") throw organizationRule("organization_closed", ConstMessagesJson.ORGANIZATION_IS_CLOSED);
            const fields: Parameters<OrganizationRepository["saveBranding"]>[1] = {};
            const changes: Record<string, { from: unknown; to: unknown }> = {};
            const note = (name: string, from: unknown, to: unknown) => { if (from !== to) changes[`branding.${name}`] = { from, to }; };

            if (change.displayName !== undefined) { fields.display_name = change.displayName; note("display_name", row.display_name ?? null, change.displayName); }
            if (change.accentColor !== undefined) { fields.accent_color = change.accentColor; note("accent_color", row.accent_color ?? null, change.accentColor); }
            if (change.hidePoweredBy !== undefined) { fields.hide_powered_by = change.hidePoweredBy; note("hide_powered_by", Number(row.hide_powered_by) === 1 || row.hide_powered_by === true, change.hidePoweredBy); }
            if (change.slug !== undefined && change.slug !== row.slug) {
                const since = new Date(Date.now() - BRANDING_SLUG_WAIT_DAYS * 86_400_000);
                const owner = await this.organizations.findBySlug(change.slug);
                if (owner !== null && owner.id !== organizationId) {
                    throw new OrganizationRuleError("slug_taken", "Another company has that slug: choose another").withFields(fieldError("slug", "duplicate"));
                }
                const until = await this.organizations.slugWaitsUntil(change.slug, organizationId, since, BRANDING_SLUG_WAIT_DAYS);
                if (until !== null) throw new SlugWaitError(until);
                if (row.slug) await this.organizations.retireSlug(row.slug, organizationId, new Date());
                fields.slug = change.slug;
                note("slug", row.slug ?? null, change.slug);
            }
            await this.save(organizationId, fields);
            if (Object.keys(changes).length > 0) await eventBus.publish("organization.updated", { organizationId, changes, context });
        });
        return this.viewOf(await this.liveRow(organizationId), access);
    }

    /** Writes [fields]; a slug taken in the same moment by another company (the unique index) is a slug_taken. */
    private async save(organizationId: string, fields: Parameters<OrganizationRepository["saveBranding"]>[1]): Promise<void> {
        try {
            await this.organizations.saveBranding(organizationId, fields);
        } catch (error) {
            if ((error as { code?: string })?.code === "ER_DUP_ENTRY") {
                throw new OrganizationRuleError("slug_taken", "Another company has that slug: choose another").withFields(fieldError("slug", "duplicate"));
            }
            throw error;
        }
    }

    /**
     * POST /organization/branding/logo { upload_id }: the logo is the file of a finished upload of [userId] in this company. It must be
     * a PNG, JPEG or WebP (read from the bytes) of at most LOGO_LIMITS.max_bytes and LOGO_LIMITS pixels per side. The bytes are copied to
     * a file of their own, so the logo does not depend on the upload.
     */
    async setLogo(organizationId: string, userId: string, uploadId: string, context: EventContext): Promise<BrandingView> {
        const access = await this.requireLevel(organizationId, "basic");
        if (!isModuleActive("uploads")) throw new OrganizationRuleError("uploads_off", "The logo comes from an upload and the module uploads is off");
        const upload = await this.uploads.findByUploadId(uploadId);
        if (upload === null || upload.user_id !== userId) {
            throw new OrganizationRuleError("invalid", "That upload does not exist for you").withFields(fieldError("upload_id", "not_found"));
        }
        if (upload.status !== "complete") {
            throw new OrganizationRuleError("invalid", "The upload is not finished").withFields(fieldError("upload_id", "invalid", { reason: "not_complete" }));
        }
        if (Number(upload.size) > LOGO_LIMITS.max_bytes) {
            throw new OrganizationRuleError("invalid", `The logo is at most ${LOGO_LIMITS.max_bytes} bytes`)
                .withFields(fieldError("upload_id", "out_of_range", { reason: "file_size", max: LOGO_LIMITS.max_bytes }));
        }
        const bytes = await this.readUpload(upload.storage_key);
        const info = imageInfoOf(bytes);
        if (info === null) {
            throw new OrganizationRuleError("invalid", "The logo must be a PNG, JPEG or WebP image")
                .withFields(fieldError("upload_id", "invalid", { reason: "unsupported_type" }));
        }
        const smallest = Math.min(info.width, info.height);
        const biggest = Math.max(info.width, info.height);
        if (smallest < LOGO_LIMITS.min_pixels || biggest > LOGO_LIMITS.max_pixels) {
            throw new OrganizationRuleError("invalid", `The logo is ${LOGO_LIMITS.min_pixels} to ${LOGO_LIMITS.max_pixels} pixels on each side`)
                .withFields(fieldError("upload_id", "out_of_range", { reason: "dimensions", min: LOGO_LIMITS.min_pixels, max: LOGO_LIMITS.max_pixels }));
        }
        const contentType = IMAGE_CONTENT_TYPES[info.type];
        const key = `organization-logos/${randomBytes(12).toString("hex")}.${EXTENSIONS[contentType]}`;
        await getFileStorage().save(key, bytes, { contentType, isPublic: false });
        let previous: string | null = null;
        try {
            await withTransaction(async () => {
                const row = await this.organizations.lockOrganization(organizationId);
                if (row === null) throw notFound();
                if (row.status === "closed") throw organizationRule("organization_closed", ConstMessagesJson.ORGANIZATION_IS_CLOSED);
                previous = row.logo_storage_key;
                await this.organizations.saveBranding(organizationId, { logo_storage_key: key, logo_content_type: contentType, logo_width: info.width, logo_height: info.height });
                await eventBus.publish("organization.updated", {
                    organizationId, changes: { "branding.logo": { from: row.logo_storage_key !== null, to: true } }, context,
                });
            });
        } catch (error) {
            // Nothing points to the new file: it goes, so the storage keeps no orphan
            await deleteLogoFile(key);
            throw error;
        }
        // Only after the commit: the old file is not used any more (its address answers 404 from now on)
        if (previous !== null && previous !== key) await deleteLogoFile(previous);
        return this.viewOf(await this.liveRow(organizationId), access);
    }

    /** DELETE /organization/branding/logo: the company has no logo; its file is deleted from the storage after the commit. */
    async removeLogo(organizationId: string, context: EventContext): Promise<BrandingView> {
        const access = await this.requireLevel(organizationId, "basic");
        let previous: string | null = null;
        await withTransaction(async () => {
            const row = await this.organizations.lockOrganization(organizationId);
            if (row === null) throw notFound();
            if (row.status === "closed") throw organizationRule("organization_closed", ConstMessagesJson.ORGANIZATION_IS_CLOSED);
            if (row.logo_storage_key === null) return;
            previous = row.logo_storage_key;
            await this.organizations.saveBranding(organizationId, { logo_storage_key: null, logo_content_type: null, logo_width: null, logo_height: null });
            await eventBus.publish("organization.updated", { organizationId, changes: { "branding.logo": { from: true, to: false } }, context });
        });
        if (previous !== null) await deleteLogoFile(previous);
        return this.viewOf(await this.liveRow(organizationId), access);
    }

    private async readUpload(storageKey: string): Promise<Buffer> {
        const file = await getFileStorage().read(storageKey);
        if (file === null) throw new OrganizationRuleError("invalid", "The file of the upload is not in the storage").withFields(fieldError("upload_id", "not_found"));
        const chunks: Buffer[] = [];
        let total = 0;
        for await (const chunk of file.stream) {
            const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
            total += part.length;
            if (total > LOGO_LIMITS.max_bytes) {
                throw new OrganizationRuleError("invalid", "The logo is too big").withFields(fieldError("upload_id", "out_of_range", { reason: "file_size", max: LOGO_LIMITS.max_bytes }));
            }
            chunks.push(part);
        }
        return Buffer.concat(chunks);
    }

    /**
     * GET /organization/branding/public?slug=: the sign-in page of a company by its slug. Only what a stranger may see: the name shown, the
     * logo, the color and whether the brand of the SaaS is hidden. null (the route answers 404) when the switch is not white_label, there is no
     * such slug, the company is closed or its plan does not include white label: all the same answer, so nothing says whether it exists.
     */
    async publicBySlug(slug: string): Promise<AppliedBranding | null> {
        if (brandingMode() !== "white_label") return null;
        const row = await this.organizations.findBySlug(slug);
        return row === null || row.status === "closed" ? null : this.publicOf(row);
    }

    /** What a stranger may see of [row] (found by its slug or by its custom domain), or null when white label does not apply to it. */
    async publicOf(row: Organization): Promise<AppliedBranding | null> {
        const access = await brandingAccessOf(row.id);
        // A client workspace answers with the brand of its agency (2.1l.2); the same 404 as always when nothing applies
        const agency = await this.providerOf(row);
        if (agency !== null) return this.inherited(row, agency, access.level);
        return access.level === "white_label" ? appliedBranding(row, access.level) : null;
    }

    /** GET /organization/branding/logo_file/:file: the stored logo, only while it applies (null: 404). */
    async publicLogo(file: string): Promise<{ stream: Readable; contentType: string } | null> {
        if (!LOGO_FILE.test(file) || brandingMode() === "off") return null;
        const manager = await this.organizations.getEntityManager();
        const rows: Array<{ id: string; status: string; logo_content_type: string }> = await manager.query(
            "SELECT id, status, logo_content_type FROM organizations WHERE logo_storage_key = ? AND is_deleted = 0 LIMIT 1", [`organization-logos/${file}`]);
        const row = rows[0];
        if (!row || row.status === "closed") return null;
        if ((await brandingAccessOf(row.id)).level === "none") return null;
        const stored = await getFileStorage().read(`organization-logos/${file}`);
        return stored === null ? null : { stream: stored.stream, contentType: row.logo_content_type };
    }

    /**
     * The agency whose brand covers the client workspace [row]: the one of brandAgencyIdOf while it has white label by its plan. null: the
     * workspace uses its own branding.
     */
    async providerOf(row: Organization): Promise<Organization | null> {
        const agencyId = brandAgencyIdOf(row);
        if (agencyId === null) return null;
        const agency = await this.organizations.findBranding(agencyId);
        if (agency === null || agency.status === "closed") return null;
        return (await brandingAccessOf(agency.id)).level === "white_label" ? agency : null;
    }

    /**
     * The branding of [row] with the agency brand of its provider [agency]: its name, color and the choice to hide the brand of the SaaS,
     * and its logo unless the workspace has a logo of its own that applies (it wins). Read from the rows each time, never stored.
     */
    private inherited(row: Organization, agency: Organization, ownLevel: BrandingLevel): AppliedBranding {
        const brand = appliedBranding(agency, "white_label") as AppliedBranding;
        const own = ownLevel !== "none" ? logoUrlOf(row) : null;
        return own !== null ? { ...brand, logo_url: own } : brand;
    }

    /** The branding that applies to [organizationId] (GET /me/context); null when the switch or the plan do not give it. */
    async appliedOf(organizationId: string): Promise<AppliedBranding | null> {
        if (brandingMode() === "off") return null;
        const row = await this.organizations.findBranding(organizationId);
        if (row === null || row.status === "closed") return null;
        const level = (await brandingAccessOf(organizationId)).level;
        const agency = await this.providerOf(row);
        return agency !== null ? this.inherited(row, agency, level) : appliedBranding(row, level);
    }

    /** The name the emails of the company are sent in (white label only), or null: the sender name of the SaaS. */
    async senderNameOf(organizationId: string): Promise<string | null> {
        if (brandingMode() !== "white_label") return null;
        const row = await this.organizations.findBranding(organizationId);
        if (row === null) return null;
        const agency = await this.providerOf(row);
        if (agency !== null) return agency.display_name ?? agency.name;
        return (await brandingAccessOf(organizationId)).level === "white_label" ? (row.display_name ?? row.name) : null;
    }

    /**
     * The names an invitation says. [company]: the one the person will enter, with its display name when its branding applies. A client
     * workspace keeps its own name (the brand it wears is the one of its agency), and [agency] is that agency; null for everybody else.
     */
    async invitationNamesOf(organization: Pick<Organization, "id" | "name">): Promise<{ company: string; agency: string | null }> {
        const row = brandingMode() === "off" ? null : await this.organizations.findBranding(organization.id);
        const agency = row === null ? null : await this.providerOf(row);
        if (agency !== null) return { company: organization.name, agency: agency.display_name ?? agency.name };
        const applied = await this.appliedOf(organization.id);
        return { company: applied?.display_name ?? organization.name, agency: null };
    }

    /** The slug a new company gets: made from its name and id, never one in use or waiting. */
    async newSlugFor(organizationId: string, name: string): Promise<string> {
        const since = new Date(Date.now() - BRANDING_SLUG_WAIT_DAYS * 86_400_000);
        return stableSlugFor(name, organizationId, await this.organizations.unavailableSlugs(since));
    }
}
