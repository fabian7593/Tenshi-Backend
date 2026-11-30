import { config } from "@TenshiJS/index";
import { ConsentInput } from "@TenshiJS/builtin/privacy/repositories/ConsentRepository";

/** Whether [type] is one of PRIVACY.CONSENT_TYPES. */
export function isKnownConsentType(type: unknown): type is string {
    return typeof type === "string" && (config.PRIVACY?.CONSENT_TYPES ?? []).includes(type);
}

/** { type, version } from the body, or null when the type is unknown or the version is missing. */
export function parseConsent(raw: any): ConsentInput | null {
    if (raw === null || typeof raw !== "object" || !isKnownConsentType(raw.type)) {
        return null;
    }
    const version = typeof raw.version === "string" || typeof raw.version === "number" ? String(raw.version).trim() : "";
    if (version === "" || version.length > 50) {
        return null;
    }
    return { type: raw.type, version };
}

/**
 * The optional list of consents of a registration ({ "consents": [{ "type": "terms", "version": "1" }] }).
 * [] when the body has none; null when one of them is not valid (the request is refused).
 */
export function parseConsentList(raw: unknown): ConsentInput[] | null {
    if (raw === undefined || raw === null) {
        return [];
    }
    if (!Array.isArray(raw) || raw.length > 20) {
        return null;
    }
    const parsed = raw.map(parseConsent);
    return parsed.every(item => item !== null) ? parsed as ConsentInput[] : null;
}
