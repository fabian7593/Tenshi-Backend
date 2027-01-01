import { newsConsent, newsletterOn, newsletterProblems } from '@TenshiJS/privacy/NewsConsent';
import { unsubscribePage } from '@TenshiJS/builtin/email/utils/UnsubscribePage';
import { capabilitiesOf } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import ConfigManager from '@TenshiJS/config/ConfigManager';

/*
    The consent of the news, as the configuration says it: whether people are asked, which consent the news need, and what makes it
    impossible. No database: who has the consent is in test/e2e/Newsletter.e2e.test.ts.
*/

const configOf = (email: object, privacy: object = {}): any => ({
    EMAIL: { ANNOUNCEMENT_CONSENT: '', NEWSLETTER: { ENABLED: false, CONSENT_VERSION: '2026-01' }, ...email },
    PRIVACY: { CONSENT_TYPES: ['terms', 'privacy', 'marketing'], REQUIRED_CONSENTS: [{ type: 'terms', version: '1' }], ...privacy },
});
const ON = { NEWSLETTER: { ENABLED: true, CONSENT_VERSION: '7' } };

describe('the consent of the news', () => {
    it('by default nobody is asked and the news need no consent', () => {
        expect(newsletterOn(configOf({}))).toBe(false);
        expect(newsConsent(configOf({}))).toBeNull();
        expect(newsletterProblems(configOf({}))).toEqual([]);
        // A configuration of before, without the section
        expect(newsConsent({ EMAIL: {} } as any)).toBeNull();
    });

    it('the one setting turns it on whole: people are asked and the news need "marketing"', () => {
        expect(newsletterOn(configOf(ON))).toBe(true);
        expect(newsConsent(configOf(ON))).toEqual({ type: 'marketing', version: '7' });
        expect(newsletterProblems(configOf(ON))).toEqual([]);
    });

    it('EMAIL.ANNOUNCEMENT_CONSENT names another consent, and alone it asks nobody', () => {
        expect(newsConsent(configOf({ ...ON, ANNOUNCEMENT_CONSENT: 'offers' }))).toEqual({ type: 'offers', version: '7' });
        expect(newsConsent(configOf({ ANNOUNCEMENT_CONSENT: 'offers' }))).toEqual({ type: 'offers', version: '2026-01' });
        expect(newsletterOn(configOf({ ANNOUNCEMENT_CONSENT: 'offers' }))).toBe(false);
    });

    it('says what makes it impossible: a consent that does not exist, one that is obligatory, no version', () => {
        expect(newsletterProblems(configOf(ON, { CONSENT_TYPES: ['terms'] })).join()).toContain('PRIVACY.CONSENT_TYPES');
        expect(newsletterProblems(configOf({ ANNOUNCEMENT_CONSENT: 'offers' })).join()).toContain('EMAIL.ANNOUNCEMENT_CONSENT needs the consent "offers"');
        expect(newsletterProblems(configOf(ON, { REQUIRED_CONSENTS: [{ type: 'marketing', version: '1' }] })).join()).toContain('the news are always optional');
        expect(newsletterProblems(configOf({ NEWSLETTER: { ENABLED: true, CONSENT_VERSION: 'x'.repeat(51) } })).join()).toContain('CONSENT_VERSION');
    });

    it('the capabilities say whether to show the box of the sign-up', () => {
        const config = ConfigManager.getInstance().getConfig();
        const before = config.EMAIL.NEWSLETTER;
        try {
            config.EMAIL.NEWSLETTER = { ENABLED: true, CONSENT_VERSION: '1' };
            expect(capabilitiesOf(config).newsletter).toBe(true);
            config.EMAIL.NEWSLETTER = { ENABLED: false, CONSENT_VERSION: '1' };
            expect(capabilitiesOf(config).newsletter).toBe(false);
        } finally {
            config.EMAIL.NEWSLETTER = before;
        }
    });

    it('the page of the link offers to subscribe to who never said yes, though the address is fine', () => {
        const page = (subscribed: boolean) => unsubscribePage({ email_status: 'ok', subscribed, language: 'en' }, 'token');
        expect(page(true)).toContain('/email/unsubscribe/token');
        expect(page(false)).toContain('/email/resubscribe/token');
    });
});
