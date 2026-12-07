import { AppConfig } from "tenshi/config/ConfigManager";

/*
    The consents every account must have at the CURRENT version of their text (PRIVACY.REQUIRED_CONSENTS, for example the terms and the
    privacy policy). Tenshi brings no legal text: the project lists the types and the version of each text it publishes.

        missingFromBody(required, given)        the ones a registration body does not carry at the current version (POST /auth/register)
        missingForAccount(required, history)    the ones an account has not accepted at the current version (GET /me/context)
        requiredConsentProblems(config)         what is wrong with the list (the start and `config check` use it)

    The version is compared as a text: any difference ("2026-01" and "2026-02") means the person has not accepted the new text yet.
*/

/** A consent an account must have: the type and the version of its text that is in force. */
export interface RequiredConsent {
    type: string;
    version: string;
}

/** What an account has accepted (a row of the table consents). */
export interface ConsentRecord {
    id: number;
    type: string;
    version: string;
    granted_at: Date;
    revoked_at: Date | null;
}

/** The consents of [required] that [given] (the consents of a registration body) does not carry at the current version. */
export function missingFromBody(required: ReadonlyArray<RequiredConsent>, given: ReadonlyArray<{ type: string; version: string }>): RequiredConsent[] {
    return required.filter(item => !given.some(consent => consent.type === item.type && consent.version === item.version));
}

/** The consents of [required] whose latest acceptance in [history] (not revoked) is not the current version, or that were never accepted. */
export function missingForAccount(required: ReadonlyArray<RequiredConsent>, history: ReadonlyArray<ConsentRecord>): RequiredConsent[] {
    return required.filter(item => {
        const latest = history
            .filter(record => record.type === item.type && record.revoked_at === null)
            .sort((a, b) => new Date(b.granted_at).getTime() - new Date(a.granted_at).getTime() || b.id - a.id)[0];
        return latest === undefined || latest.version !== item.version;
    });
}

/** What makes PRIVACY.REQUIRED_CONSENTS impossible: a type that is not in CONSENT_TYPES, a version that is empty or too long, a type listed twice. */
export function requiredConsentProblems(config: AppConfig): string[] {
    const problems: string[] = [];
    const known = config.PRIVACY?.CONSENT_TYPES ?? [];
    const seen = new Set<string>();
    (config.PRIVACY?.REQUIRED_CONSENTS ?? []).forEach((item, index) => {
        const where = `PRIVACY.REQUIRED_CONSENTS[${index}]`;
        if (!known.includes(item.type)) problems.push(`${where} has the type "${item.type}", which is not one of PRIVACY.CONSENT_TYPES (${known.join(", ")})`);
        else if (seen.has(item.type)) problems.push(`${where} repeats the type "${item.type}" (one version per type)`);
        seen.add(item.type);
        if (item.version === "" || item.version.length > 50) problems.push(`${where} needs a version of 1 to 50 characters`);
    });
    return problems;
}
