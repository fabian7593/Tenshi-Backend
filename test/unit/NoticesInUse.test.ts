import ConfigManager from '@TenshiJS/config/ConfigManager';
import NotificationDTO from '@TenshiJS/builtin/notification/dtos/NotificationDTO';
import { noticeInUse } from '@TenshiJS/builtin/notification/utils/NoticesInUse';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';

/* Which notices of the system the owner sees: the ones this SaaS can send with what it has on. Without a database. */

describe('the notices this SaaS can send', () => {
    const { TENANCY, PAYMENTS, NOTIFICATIONS } = ConfigManager.getInstance().getConfig();
    const before = { tenancy: { ...TENANCY }, manual: PAYMENTS.PROVIDERS.MANUAL, welcome: NOTIFICATIONS.WELCOME_ENABLED };
    let on: Set<string>;

    beforeEach(() => {
        on = new Set(['billing', 'payments']);
        jest.spyOn(moduleRegistry, 'isActive').mockImplementation(name => on.has(name));
        Object.assign(TENANCY, { MODE: 'single', CUSTOM_DOMAINS: false });
    });
    afterEach(() => {
        jest.restoreAllMocks();
        Object.assign(TENANCY, before.tenancy);
        PAYMENTS.PROVIDERS.MANUAL = before.manual;
        NOTIFICATIONS.WELCOME_ENABLED = before.welcome;
    });
    const inUse = (...codes: string[]) => codes.filter(noticeInUse);

    it('without companies, credits nor domains, their notices are out; the ones of the plan and of the project stay', () => {
        expect(inUse('CUSTOM_DOMAIN_FAILED', 'ORGANIZATION_CLOSED', 'PLAN_FIT_MEMBER_PAUSED', 'CREDITS_LOW', 'AI_CONVERSATION_SHARED', 'AI_MODEL_BLOCKED', 'SCHEDULE_DONE')).toEqual([]);
        expect(inUse('SUBSCRIPTION_ENDED', 'PAYMENT_REFUNDED', 'AI_PROVIDER_REFUSED', 'ORDER_SHIPPED')).toHaveLength(4);
    });

    it('what is turned on brings its notices back', () => {
        PAYMENTS.PROVIDERS.MANUAL = { ...before.manual, ENABLED: false } as typeof before.manual;
        expect(noticeInUse('TRANSFER_APPROVED')).toBe(false);
        PAYMENTS.PROVIDERS.MANUAL = { ...before.manual, ENABLED: true } as typeof before.manual;
        expect(noticeInUse('TRANSFER_APPROVED')).toBe(true);
        NOTIFICATIONS.WELCOME_ENABLED = false;
        expect(noticeInUse('WELCOME')).toBe(false);
        NOTIFICATIONS.WELCOME_ENABLED = true;
        expect(noticeInUse('WELCOME')).toBe(true);
        on.add('credits').add('organizations');
        Object.assign(TENANCY, { MODE: 'multi' });
        expect(inUse('CREDITS_LOW', 'CREDITS_AUTO_PAY_FAILED', 'ORGANIZATION_CLOSED', 'PLAN_FIT_MEMBER_PAUSED')).toHaveLength(4);
        expect(noticeInUse('CUSTOM_DOMAIN_FAILED')).toBe(false);
        Object.assign(TENANCY, { CUSTOM_DOMAINS: true });
        expect(noticeInUse('CUSTOM_DOMAIN_FAILED')).toBe(true);
    });

    it('the API says it of each text; a template somebody wrote is always in use', () => {
        const answer = (row: object) => new NotificationDTO({} as any).entityToResponse({ id: 1, language: 'en', ...row } as any).in_use;
        expect(answer({ code: 'CREDITS_LOW', customized: 0 })).toBe(false);
        expect(answer({ code: 'SUBSCRIPTION_ENDED', customized: 0 })).toBe(true);
        expect(answer({ code: 'CREDITS_LOW', customized: null })).toBe(true);
    });
});
