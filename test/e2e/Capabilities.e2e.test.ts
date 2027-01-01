import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { formatDate } from '@TenshiJS/i18n/Formats';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { LogTransporter } from '@TenshiJS/services/EmailServices/Transporters/LogTransporter';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import * as ModuleRegistry from '@TenshiJS/modules/ModuleRegistry';
import { PROOF_CONTENT_TYPES } from '@TenshiJS/payments/ProofTypes';
import { PaymentProviderFactory } from '@TenshiJS/payments/PaymentProviderFactory';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { requiredConsents } from '../support/consents';

/*
    end to end: GET /app/capabilities (public: API key, no JWT) says what the backend offers, from the configuration and the
    modules that are on, kept for a few seconds, with no secret. AUTH.REGISTRATION_ENABLED = false closes POST /auth/register.
*/

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const KEYS = ['billing', 'languages', 'leads', 'news_emails', 'newsletter', 'notifications', 'oauth_providers', 'password_recovery', 'registration', 'require_email_confirmation', 'required_consents', 'saas', 'sessions', 'tenancy', 'timezone', 'two_factor'];

describeWithDb('e2e: GET /app/capabilities', () => {
    let app: Express;
    const api = () => request(app);
    const get = () => api().get('/app/capabilities').set('x-api-key', apiKey);
    const original = JSON.parse(JSON.stringify({ auth: config.AUTH, twoFactorKey: config.TWO_FACTOR.ENCRYPTION_KEY }));

    beforeAll(async () => {
        app = await createApp();
    });

    beforeEach(() => resetCapabilitiesCacheForTests());
    afterEach(() => {
        config.AUTH = JSON.parse(JSON.stringify(original.auth));
        config.TWO_FACTOR.ENCRYPTION_KEY = original.twoFactorKey;
        EmailService.useTransporter(new LogTransporter());
        resetCapabilitiesCacheForTests();
    });

    afterAll(async () => {
        EmailService.resetInstance();
        const ds = await Database.getInstance();
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        getPermissionService().invalidate();
        await Database.closeConnection();
    });

    it('is public: the API key is needed, a JWT is not', async () => {
        expect((await api().get('/app/capabilities')).status).toBe(400);
        const res = await get();
        expect(res.status).toBe(200);
        expect(Object.keys(res.body.data).sort()).toEqual(KEYS);
    });

    it('says what the configuration says, and never a secret', async () => {
        config.TWO_FACTOR.ENCRYPTION_KEY = '';
        EmailService.useTransporter(new LogTransporter());
        const off = (await get()).body.data;
        expect(off).toEqual(expect.objectContaining({
            registration: true, require_email_confirmation: true, password_recovery: false, two_factor: false,
            tenancy: 'single', sessions: { max_per_user: 0, on_limit: 'close_oldest' }, news_emails: true,
        }));
        expect(Array.isArray(off.oauth_providers)).toBe(true);
        // The shape of the SaaS and its switches: single is personal, with every company switch off
        expect(off.saas).toEqual({
            shape: 'personal', signup_creates_organization: false, users_can_create_organizations: false, max_owned_organizations: config.TENANCY.MAX_OWNED_ORGANIZATIONS,
            seats: false, org_custom_roles: false, members_direct_add: false, support_access: 'off',
            support_session_minutes: config.TENANCY.SUPPORT_SESSION_MINUTES, org_branding: 'off', custom_domains: false, sub_accounts: false, sub_account_billing: 'parent',
        });
        // 2.1s: the active languages, the default one first (what a language picker shows)
        expect(off.languages).toEqual(['en', 'es', 'pt-BR', 'zh-CN', 'ja']);

        resetCapabilitiesCacheForTests();
        config.TWO_FACTOR.ENCRYPTION_KEY = 'x'.repeat(40);
        config.AUTH.REGISTRATION_ENABLED = false;
        config.AUTH.REQUIRE_EMAIL_CONFIRMATION = false;
        config.AUTH.SESSIONS = { MAX_PER_USER: 2, ON_LIMIT: 'refuse_new' };
        EmailService.useTransporter({ name: 'outbox', sendMail: async () => true });
        const body = (await get()).body;
        expect(body.data).toEqual(expect.objectContaining({
            registration: false, require_email_confirmation: false, password_recovery: true, two_factor: true,
            sessions: { max_per_user: 2, on_limit: 'refuse_new' },
        }));
        const text = JSON.stringify(body);
        for (const secret of [config.SERVER.SECRET_API_KEY, config.JWT.MAIN_TOKEN.SECRET_KEY, config.TWO_FACTOR.ENCRYPTION_KEY, config.DB.PASSWORD, config.COMPANY.BACKEND_HOST]) {
            if (secret) expect(text).not.toContain(secret);
        }
    });

    it('billing says when the card of a free trial is asked (live), and is null when the module billing is off', async () => {
        const saved = config.PLANS.TRIAL_PAYMENT_METHOD;
        try {
            expect((await get()).body.data.billing).toEqual({
                currency: 'USD', timezone: config.PLANS.TIMEZONE, trial_payment_method: 'end', renewal_notice_days: config.PLANS.RENEWAL_NOTICE_DAYS, paypal_renewal: null, cancel_reasons: ['too_expensive', 'missing_features', 'not_using', 'switching', 'other'],
                proof_max_bytes: config.PAYMENTS.PROOF_MAX_MB * 1024 * 1024, proof_types: ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'],
                payment_methods: true, wallets: [],
            });
            config.PLANS.TRIAL_PAYMENT_METHOD = 'start';
            resetCapabilitiesCacheForTests();
            expect((await get()).body.data.billing).toEqual(expect.objectContaining({ trial_payment_method: 'start' }));
            // The module off: the object is null (the key stays, so a web reads one shape)
            const active = jest.spyOn(ModuleRegistry, 'isModuleActive').mockImplementation(name => name !== 'billing');
            resetCapabilitiesCacheForTests();
            const off = (await get()).body.data;
            active.mockRestore();
            expect(off.billing).toBeNull();
        } finally {
            config.PLANS.TRIAL_PAYMENT_METHOD = saved;
            resetCapabilitiesCacheForTests();
        }
    });

    it('2.1x: billing.wallets offers Apple Pay and Google Pay while Stripe is on and PAYMENTS.PROVIDERS.STRIPE.WALLETS is true', async () => {
        const saved = config.PAYMENTS.PROVIDERS.STRIPE;
        const wallets = async () => { PaymentProviderFactory.reset(); resetCapabilitiesCacheForTests(); return (await get()).body.data.billing; };
        try {
            config.PAYMENTS.PROVIDERS.STRIPE = { ENABLED: true, SECRET_KEY: 'sk_test_not_real', WEBHOOK_SECRET: 'whsec_not_real', WALLETS: true } as any;
            expect(await wallets()).toEqual(expect.objectContaining({ payment_methods: true, wallets: ['apple_pay', 'google_pay'] }));
            config.PAYMENTS.PROVIDERS.STRIPE = { ...config.PAYMENTS.PROVIDERS.STRIPE, WALLETS: false } as any;
            expect((await wallets()).wallets).toEqual([]);
        } finally {
            config.PAYMENTS.PROVIDERS.STRIPE = saved;
            PaymentProviderFactory.reset();
            resetCapabilitiesCacheForTests();
        }
    });

    it('timezone is the same live zone, and it is there also without billing', async () => {
        const saved = config.PLANS.TIMEZONE;
        try {
            config.PLANS.TIMEZONE = 'America/Costa_Rica';
            resetCapabilitiesCacheForTests();
            const { timezone, billing } = (await get()).body.data;
            expect(timezone).toBe('America/Costa_Rica');
            expect(billing.timezone).toBe(timezone);
        } finally {
            config.PLANS.TIMEZONE = saved;
            resetCapabilitiesCacheForTests();
        }
    });

    it('billing.timezone is the live time zone of the billing dates: with it a web writes the same day as the emails and the receipts', async () => {
        const saved = config.PLANS.TIMEZONE;
        // 9 at night of the 24th in Costa Rica, already the 25th in UTC
        const end = '2026-12-25T03:00:00.000Z';
        try {
            for (const [zone, day] of [['America/Costa_Rica', '24'], ['UTC', '25']] as const) {
                config.PLANS.TIMEZONE = zone;
                resetCapabilitiesCacheForTests();
                const timeZone = (await get()).body.data.billing.timezone;
                expect(timeZone).toBe(zone);
                // What a web does with it, next to what the emails and the receipts write
                expect(new Intl.DateTimeFormat('en', { day: 'numeric', timeZone }).format(new Date(end))).toBe(day);
                expect(formatDate(end, 'en', config.PLANS.TIMEZONE)).toContain(day);
            }
        } finally {
            config.PLANS.TIMEZONE = saved;
            resetCapabilitiesCacheForTests();
        }
    });

    it('billing gives the one currency of the project (PAYMENTS.CURRENCY, live): the forms of the admin show it', async () => {
        const saved = config.PAYMENTS.CURRENCY;
        try {
            config.PAYMENTS.CURRENCY = 'CRC';
            resetCapabilitiesCacheForTests();
            expect((await get()).body.data.billing.currency).toBe('CRC');
        } finally {
            config.PAYMENTS.CURRENCY = saved;
            resetCapabilitiesCacheForTests();
        }
    });

    it('billing gives the limit and the kinds of the receipt of a manual payment (PAYMENTS.PROOF_MAX_MB, live), the same ones the upload checks', async () => {
        const saved = config.PAYMENTS.PROOF_MAX_MB;
        try {
            config.PAYMENTS.PROOF_MAX_MB = 2;
            resetCapabilitiesCacheForTests();
            const billing = (await get()).body.data.billing;
            expect(billing.proof_max_bytes).toBe(2 * 1024 * 1024);
            expect(billing.proof_types).toEqual([...PROOF_CONTENT_TYPES]);
            config.PAYMENTS.PROOF_MAX_MB = 12;
            resetCapabilitiesCacheForTests();
            expect((await get()).body.data.billing.proof_max_bytes).toBe(12 * 1024 * 1024);
        } finally {
            config.PAYMENTS.PROOF_MAX_MB = saved;
            resetCapabilitiesCacheForTests();
        }
    });

    it('billing says how PayPal renews (live) while PayPal is on, and null while it is off', async () => {
        const paypal = config.PAYMENTS.PROVIDERS.PAYPAL;
        const saved = { enabled: paypal?.ENABLED, renewal: paypal?.RENEWAL };
        try {
            paypal.ENABLED = true;
            paypal.RENEWAL = 'manual';
            resetCapabilitiesCacheForTests();
            expect((await get()).body.data.billing.paypal_renewal).toBe('manual');
            paypal.RENEWAL = 'automatic';
            resetCapabilitiesCacheForTests();
            expect((await get()).body.data.billing.paypal_renewal).toBe('automatic');
            paypal.ENABLED = false;
            resetCapabilitiesCacheForTests();
            expect((await get()).body.data.billing.paypal_renewal).toBeNull();
        } finally {
            paypal.ENABLED = saved.enabled;
            paypal.RENEWAL = saved.renewal;
            resetCapabilitiesCacheForTests();
        }
    });

    it('is kept for a few seconds (the header and the memory)', async () => {
        const first = await get();
        expect(first.headers['cache-control']).toBe('public, max-age=5');
        config.AUTH.REGISTRATION_ENABLED = false;
        // Still the old answer: the configuration change shows up when the memory expires
        expect((await get()).body.data.registration).toBe(true);
        resetCapabilitiesCacheForTests();
        expect((await get()).body.data.registration).toBe(false);
    });

    it('AUTH.REGISTRATION_ENABLED = false closes POST /auth/register with 403 registration_disabled (and creates nothing)', async () => {
        config.AUTH.REGISTRATION_ENABLED = false;
        const email = `${run}-closed@example.com`;
        const res = await api().post('/auth/register').set('x-api-key', apiKey).send({ email, password: 'Valid#Pass1', first_name: 'No', last_name: 'Way', language: 'en', consents: requiredConsents() });
        expect(res.status).toBe(403);
        expect(res.body.data).toEqual({ reason: 'registration_disabled' });
        expect(await (await Database.getInstance()).getRepository(User).count({ where: { email } })).toBe(0);
    });
});
