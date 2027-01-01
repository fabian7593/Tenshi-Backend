import ConfigManager, { AppConfig } from "tenshi/config/ConfigManager";

/*
    The consent of the emails of news, as the configuration says it (no database here; who has it is in
    tenshi/services/EmailServices/Newsletter.ts):

        newsletterOn(config)        whether people are asked: the box of the sign-up, and once who never answered (EMAIL.NEWSLETTER.ENABLED)
        newsConsent(config)         the consent the news need, or null when everybody gets them until they unsubscribe
        newsletterProblems(config)  what makes it impossible (the start and `config check` use it)
*/

/** The type of consent of the news when EMAIL.ANNOUNCEMENT_CONSENT does not name another one. */
export const DEFAULT_NEWS_CONSENT = "marketing";

export interface NewsConsent {
    type: string;
    version: string;
}

const configuration = (): AppConfig => ConfigManager.getInstance().getConfig();

/** Whether the application asks for the news: a box in the sign-up, and once to who never answered. */
export function newsletterOn(config: AppConfig = configuration()): boolean {
    return config.EMAIL?.NEWSLETTER?.ENABLED === true;
}

/** The consent the emails of news need, or null when everybody gets them until they unsubscribe. */
export function newsConsent(config: AppConfig = configuration()): NewsConsent | null {
    const named = String(config.EMAIL?.ANNOUNCEMENT_CONSENT ?? "").trim();
    if (named === "" && !newsletterOn(config)) return null;
    return { type: named === "" ? DEFAULT_NEWS_CONSENT : named, version: config.EMAIL.NEWSLETTER?.CONSENT_VERSION ?? "1" };
}

/** What makes the newsletter impossible: a consent the application does not know, or one it makes obligatory. */
export function newsletterProblems(config: AppConfig): string[] {
    const consent = newsConsent(config);
    if (consent === null) return [];
    const key = String(config.EMAIL.ANNOUNCEMENT_CONSENT ?? "") === "" ? "EMAIL.NEWSLETTER" : "EMAIL.ANNOUNCEMENT_CONSENT";
    const problems: string[] = [];
    const known = config.PRIVACY?.CONSENT_TYPES ?? [];
    if (!known.includes(consent.type)) {
        problems.push(`${key} needs the consent "${consent.type}", which is not one of PRIVACY.CONSENT_TYPES (${known.join(", ")})`);
    }
    if ((config.PRIVACY?.REQUIRED_CONSENTS ?? []).some(item => item.type === consent.type)) {
        problems.push(`${key} uses the consent "${consent.type}", which is in PRIVACY.REQUIRED_CONSENTS: the news are always optional, take it out of that list`);
    }
    if (consent.version === "" || consent.version.length > 50) problems.push("EMAIL.NEWSLETTER.CONSENT_VERSION needs 1 to 50 characters");
    return problems;
}
