import { createHmac } from 'crypto';
import nodemailer from 'nodemailer';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { EMAIL_STATUSES, emailMetrics, emailStatusOf, setEmailStatus, setEmailStatusOf, suppressionReason } from '@TenshiJS/services/EmailServices/EmailDelivery';
import { unsubscribeHeaders, unsubscribeToken, unsubscribeUrl, userOfUnsubscribeToken } from '@TenshiJS/services/EmailServices/Unsubscribe';
import { SVIX_TOLERANCE_SECONDS, ResendWebhookProvider, verifySvix } from '@TenshiJS/services/EmailServices/Webhooks/ResendWebhookProvider';
import { EmailWebhookError, IEmailWebhookProvider } from '@TenshiJS/services/EmailServices/Webhooks/IEmailWebhookProvider';
import { emailWebhookProvider, registerEmailWebhookProvider, resetEmailWebhookProvidersForTests } from '@TenshiJS/services/EmailServices/Webhooks/EmailWebhookRegistry';
import { safeHeaders } from '@TenshiJS/services/EmailServices/EmailFrom';
import { SmtpTransporter } from '@TenshiJS/services/EmailServices/Transporters/SmtpTransporter';
import { ResendTransporter } from '@TenshiJS/services/EmailServices/Transporters/ResendTransporter';
import { BrevoTransporter } from '@TenshiJS/services/EmailServices/Transporters/BrevoTransporter';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { unsubscribePage } from '@TenshiJS/builtin/email/utils/UnsubscribePage';

/*
    The delivery state of the emails, without a database: what each state allows, the counters, the signed link of
    unsubscribe, the Svix signature of the webhooks of Resend (signatures made here, no network), the registry of providers,
    the safe headers and that every transporter carries them.
*/

describe('what a delivery state allows', () => {
    it('transactional goes to everybody but a bounced address; news only to an ok one', () => {
        const table: Array<[any, 'transactional' | 'news', string | null]> = [
            [null, 'news', null], ['ok', 'news', null], ['ok', 'transactional', null],
            ['unsubscribed', 'news', 'unsubscribed'], ['unsubscribed', 'transactional', null],
            ['complained', 'news', 'complained'], ['complained', 'transactional', null],
            ['bounced', 'news', 'bounced'], ['bounced', 'transactional', 'bounced'],
        ];
        for (const [status, category, expected] of table) expect(suppressionReason(status, category)).toBe(expected);
        expect(EMAIL_STATUSES).toEqual(['ok', 'unsubscribed', 'bounced', 'complained']);
    });

    it('counts what was not sent, by reason and by category, and answers a copy', () => {
        emailMetrics.reset();
        emailMetrics.sent();
        emailMetrics.failed();
        emailMetrics.suppressed('bounced', 'news');
        emailMetrics.suppressed('bounced', 'news');
        emailMetrics.suppressed('unsubscribed', 'news');
        const snapshot = emailMetrics.snapshot();
        expect(snapshot).toEqual({ sent: 1, failed: 1, suppressed: 3, suppressedByReason: { bounced: 2, unsubscribed: 1 }, suppressedByCategory: { news: 3 } });
        snapshot.suppressedByReason.bounced = 99;
        expect(EmailService.metrics().suppressedByReason.bounced).toBe(2);
        emailMetrics.reset();
        expect(emailMetrics.snapshot().suppressed).toBe(0);
    });

    it('without a connected database nothing is looked up and nothing changes', async () => {
        expect(await emailStatusOf('a@example.com')).toBeNull();
        expect(await setEmailStatus('a@example.com', 'bounced', 'webhook')).toBe(false);
        expect(await setEmailStatusOf('1', 'ok', 'unsubscribed', 'unsubscribe')).toBe(false);
        // Nothing to change: the same state, and a complaint is never lowered to a bounce
        expect(await setEmailStatusOf('1', 'ok', 'ok', 'profile')).toBe(false);
        expect(await setEmailStatusOf('1', 'complained', 'bounced', 'webhook')).toBe(false);
    });
});

describe('the signed link of unsubscribe', () => {
    it('is made for one user, has no expiry and refuses anything else', () => {
        const token = unsubscribeToken('42');
        expect(userOfUnsubscribeToken(token)).toBe('42');
        expect(userOfUnsubscribeToken(unsubscribeToken('7f0c1e2a-0000-4000-8000-000000000000'))).toBe('7f0c1e2a-0000-4000-8000-000000000000');
        const [id, signature] = token.split('.');
        expect(userOfUnsubscribeToken(`${Buffer.from('43').toString('base64url')}.${signature}`)).toBeNull();
        expect(userOfUnsubscribeToken(`${id}.${signature.slice(0, -2)}AA`)).toBeNull();
        for (const bad of [undefined, null, 42, '', 'x', 'a.b.c', '.sig', 'id.', `${id}x.${signature}`, '!!!.???', 'x'.repeat(400)]) {
            expect(userOfUnsubscribeToken(bad)).toBeNull();
        }
    });

    it('gives the URL on the backend host and the headers of RFC 8058', () => {
        const config = ConfigManager.getInstance().getConfig();
        const original = config.COMPANY.BACKEND_HOST;
        try {
            config.COMPANY.BACKEND_HOST = 'https://api.example.com/';
            expect(unsubscribeUrl('42')).toBe(`https://api.example.com/email/unsubscribe/${unsubscribeToken('42')}`);
            config.COMPANY.BACKEND_HOST = 'https://api.example.com';
            expect(unsubscribeUrl('42')).toBe(`https://api.example.com/email/unsubscribe/${unsubscribeToken('42')}`);
            config.COMPANY.BACKEND_HOST = '';
            expect(unsubscribeUrl('42')).toBe(`email/unsubscribe/${unsubscribeToken('42')}`);
            config.COMPANY.BACKEND_HOST = 'https://api.example.com/';
            expect(unsubscribeHeaders('42')).toEqual({
                'List-Unsubscribe': `<https://api.example.com/email/unsubscribe/${unsubscribeToken('42')}>`,
                'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
            });
        } finally {
            config.COMPANY.BACKEND_HOST = original;
        }
    });

    it('stops working when the secret it derives from changes', () => {
        const config = ConfigManager.getInstance().getConfig();
        const original = config.JWT.FORGOT_PASS_TOKEN.SECRET_KEY;
        const token = unsubscribeToken('42');
        try {
            config.JWT.FORGOT_PASS_TOKEN.SECRET_KEY = original + '-rotated';
            expect(userOfUnsubscribeToken(token)).toBeNull();
        } finally {
            config.JWT.FORGOT_PASS_TOKEN.SECRET_KEY = original;
        }
        expect(userOfUnsubscribeToken(token)).toBe('42');
    });
});

//*************************************** */
//   Svix (Resend)
//*************************************** */
const KEY = Buffer.from('a-test-signing-key-of-32-bytes!!');
const SECRET = `whsec_${KEY.toString('base64')}`;

/** The headers Svix would send for [body]. */
function signed(body: string, options: { id?: string; at?: Date; secret?: Buffer } = {}) {
    const id = options.id ?? 'msg_test_1';
    const timestamp = String(Math.floor((options.at ?? new Date()).getTime() / 1000));
    const signature = createHmac('sha256', options.secret ?? KEY).update(`${id}.${timestamp}.${body}`).digest('base64');
    return { 'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': `v1,${signature}` };
}
const request = (body: string, headers: Record<string, any>) => ({ rawBody: Buffer.from(body), headers });
const failsWith = (work: () => unknown, code: string) => {
    try { work(); } catch (error: any) { expect(error).toBeInstanceOf(EmailWebhookError); expect(error.code).toBe(code); return; }
    throw new Error('it did not throw');
};

describe('the Svix signature of the webhooks of Resend', () => {
    const body = JSON.stringify({ type: 'email.bounced', data: { to: ['a@example.com'] } });

    it('accepts a request signed with the secret, also without the whsec_ prefix and with several signatures', () => {
        expect(() => verifySvix(SECRET, request(body, signed(body)))).not.toThrow();
        expect(() => verifySvix(KEY.toString('base64'), request(body, signed(body)))).not.toThrow();
        // While a secret rotates Svix sends the old and the new signature, separated by a space
        const headers = signed(body);
        const old = signed(body, { secret: Buffer.from('some-previous-signing-key-of-32by') })['svix-signature'];
        expect(() => verifySvix(SECRET, request(body, { ...headers, 'svix-signature': `${old} ${headers['svix-signature']}` }))).not.toThrow();
        expect(() => verifySvix(SECRET, request(body, { ...headers, 'svix-signature': [headers['svix-signature']] }))).not.toThrow();
    });

    it('refuses a wrong secret, another body, an unknown version, missing headers and a bad timestamp', () => {
        const headers = signed(body);
        failsWith(() => verifySvix(SECRET, request(body, signed(body, { secret: Buffer.from('another-signing-key-of-32-bytes!') }))), 'invalid_signature');
        failsWith(() => verifySvix(SECRET, request(body + ' ', headers)), 'invalid_signature');
        failsWith(() => verifySvix(SECRET, request(body, { ...headers, 'svix-signature': headers['svix-signature'].replace('v1,', 'v2,') })), 'invalid_signature');
        failsWith(() => verifySvix(SECRET, request(body, { ...headers, 'svix-signature': 'v1' })), 'invalid_signature');
        failsWith(() => verifySvix(SECRET, request(body, { ...headers, 'svix-id': 'other' })), 'invalid_signature');
        for (const name of ['svix-id', 'svix-timestamp', 'svix-signature']) {
            failsWith(() => verifySvix(SECRET, request(body, { ...headers, [name]: '' })), 'invalid_signature');
        }
        failsWith(() => verifySvix(SECRET, request(body, {})), 'invalid_signature');
        failsWith(() => verifySvix(SECRET, request(body, { ...headers, 'svix-timestamp': 'yesterday' })), 'invalid_signature');
    });

    it('refuses a request that is too old or from the future (a captured request cannot be sent again)', () => {
        const now = new Date();
        const old = new Date(now.getTime() - (SVIX_TOLERANCE_SECONDS + 5) * 1000);
        const future = new Date(now.getTime() + (SVIX_TOLERANCE_SECONDS + 5) * 1000);
        const edge = new Date(now.getTime() - (SVIX_TOLERANCE_SECONDS - 5) * 1000);
        failsWith(() => verifySvix(SECRET, request(body, signed(body, { at: old })), now), 'invalid_signature');
        failsWith(() => verifySvix(SECRET, request(body, signed(body, { at: future })), now), 'invalid_signature');
        expect(() => verifySvix(SECRET, request(body, signed(body, { at: edge })), now)).not.toThrow();
    });
});

describe('the Resend webhook provider', () => {
    const config = ConfigManager.getInstance().getConfig();
    const original = config.EMAIL.RESEND_WEBHOOK_SECRET;
    afterEach(() => { config.EMAIL.RESEND_WEBHOOK_SECRET = original; resetEmailWebhookProvidersForTests(); });
    const provider = new ResendWebhookProvider();
    const events = (body: unknown) => provider.parse(request(typeof body === 'string' ? body : JSON.stringify(body), {}));

    it('is configured only with its secret, and verifies with it', () => {
        config.EMAIL.RESEND_WEBHOOK_SECRET = '';
        expect(provider.isConfigured()).toBe(false);
        config.EMAIL.RESEND_WEBHOOK_SECRET = SECRET;
        expect(provider.isConfigured()).toBe(true);
        const body = '{"type":"email.delivered"}';
        expect(() => provider.verify(request(body, signed(body)))).not.toThrow();
        failsWith(() => provider.verify(request(body, {})), 'invalid_signature');
    });

    it('a hard bounce is "bounced" and a complaint "complained", one event per recipient; nothing else changes a state', () => {
        expect(events({ type: 'email.bounced', data: { to: ['a@example.com', ' b@example.com '], bounce: { type: 'Permanent' } } }))
            .toEqual([{ status: 'bounced', email: 'a@example.com' }, { status: 'bounced', email: 'b@example.com' }]);
        expect(events({ type: 'email.bounced', data: { to: 'a@example.com', bounce: { type: 'permanent' } } })).toEqual([{ status: 'bounced', email: 'a@example.com' }]);
        expect(events({ type: 'email.complained', data: { to: ['c@example.com'] } })).toEqual([{ status: 'complained', email: 'c@example.com' }]);
        // A temporary bounce, an unknown kind, a delivery, an opening: nothing
        expect(events({ type: 'email.bounced', data: { to: ['a@example.com'], bounce: { type: 'Transient' } } })).toEqual([]);
        expect(events({ type: 'email.bounced', data: { to: ['a@example.com'] } })).toEqual([]);
        expect(events({ type: 'email.delivered', data: { to: ['a@example.com'] } })).toEqual([]);
        expect(events({ type: 'email.opened', data: {} })).toEqual([]);
        // Recipients that are not an address are skipped
        expect(events({ type: 'email.complained', data: { to: [1, '', null, 'd@example.com'] } })).toEqual([{ status: 'complained', email: 'd@example.com' }]);
        expect(events({ type: 'email.complained', data: {} })).toEqual([]);
    });

    it('a body that is not a JSON object is refused', () => {
        failsWith(() => events('not json'), 'invalid_body');
        failsWith(() => events('null'), 'invalid_body');
    });

    it('the registry has resend, hides a provider without its secret, and takes another provider (Brevo...)', () => {
        config.EMAIL.RESEND_WEBHOOK_SECRET = '';
        failsWith(() => emailWebhookProvider('resend'), 'not_configured');
        failsWith(() => emailWebhookProvider('nobody'), 'unknown_provider');
        failsWith(() => emailWebhookProvider(undefined as any), 'unknown_provider');
        config.EMAIL.RESEND_WEBHOOK_SECRET = SECRET;
        expect(emailWebhookProvider('Resend').name).toBe('resend');

        const other: IEmailWebhookProvider = { name: 'Brevo', isConfigured: () => true, verify: () => undefined, parse: () => [{ status: 'bounced', email: 'x@example.com' }] };
        registerEmailWebhookProvider(other);
        expect(emailWebhookProvider('brevo')).toBe(other);
        resetEmailWebhookProvidersForTests();
        failsWith(() => emailWebhookProvider('brevo'), 'unknown_provider');
    });
});

//*************************************** */
//   Headers
//*************************************** */
describe('the extra headers of an email', () => {
    const headers = { 'List-Unsubscribe': '<https://api.example.com/email/unsubscribe/t>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' };

    it('keeps plain headers and drops what could inject another header or replace the message ones', () => {
        expect(safeHeaders(headers)).toEqual(headers);
        expect(safeHeaders(undefined)).toEqual({});
        expect(safeHeaders({
            'X-Ok': 'yes', 'X Bad Name': 'x', 'X-Line': 'a\r\nBcc: x@example.com', 'X-Lf': 'a\nb', 'Subject': 'other', 'from': 'x@example.com',
            'Content-Type': 'text/plain', 'X-Number': 5 as any, ['X-' + 'a'.repeat(70)]: 'long',
        })).toEqual({ 'X-Ok': 'yes' });
    });

    it('SMTP puts them in the message', async () => {
        const stream = nodemailer.createTransport({ streamTransport: true, buffer: true });
        const sendSpy = jest.spyOn(stream, 'sendMail');
        const smtp = new SmtpTransporter({ HOST: 'smtp.example.com', PORT: 587, SECURE: false, AUTH_USER: '', AUTH_PASSWORD: '', EMAIL_FROM: 'no-reply@example.com' }, stream);
        await smtp.sendMail({ toMail: 'a@example.com', subject: 's', message: '<p>x</p>', headers });
        await smtp.sendMail({ toMail: 'a@example.com', subject: 's', message: '<p>x</p>' });
        const raw = (await sendSpy.mock.results[0].value as any).message.toString();
        expect(raw).toContain('List-Unsubscribe: <https://api.example.com/email/unsubscribe/t>');
        expect(raw).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click');
        expect((sendSpy.mock.calls[1][0] as any).headers).toBeUndefined();
    });

    it('Resend and Brevo send them in their payload (and nothing when there are none)', () => {
        const resend = new ResendTransporter({ RESEND_API_KEY: 'test-key-not-real', EMAIL_FROM: 'no-reply@example.com' });
        expect((resend.buildPayload({ toMail: 'a@example.com', subject: 's', message: 'x', headers }) as any).headers).toEqual(headers);
        expect(resend.buildPayload({ toMail: 'a@example.com', subject: 's', message: 'x' })).not.toHaveProperty('headers');
        const brevo = new BrevoTransporter({ BREVO_API_KEY: 'test-key-not-real', EMAIL_FROM: 'no-reply@example.com' });
        expect((brevo.buildPayload({ toMail: 'a@example.com', subject: 's', message: 'x', headers }) as any).headers).toEqual(headers);
        expect(brevo.buildPayload({ toMail: 'a@example.com', subject: 's', message: 'x' })).not.toHaveProperty('headers');
    });
});

describe('the page of the link of unsubscribe', () => {
    const state = (email_status: any, language: string | null = 'en') => ({ email_status, subscribed: email_status === 'ok', language });

    it('shows the form that fits the state, in the language of the user, with no data of the user', () => {
        expect(unsubscribePage(state('ok'), 'tok.en')).toContain('action="/email/unsubscribe/tok.en"');
        expect(unsubscribePage(state('unsubscribed'), 'tok.en')).toContain('action="/email/resubscribe/tok.en"');
        for (const blocked of ['bounced', 'complained']) {
            const page = unsubscribePage(state(blocked), 'tok.en');
            expect(page).not.toContain('<form');
            expect(page).toContain('does not receive news');
        }
        expect(unsubscribePage(null, 'x')).toContain('This link is not valid.');
        expect(unsubscribePage(state('ok', 'es-CR'), 'tok')).toContain('lang="es"');
        expect(unsubscribePage(state('ok', 'es-CR'), 'tok')).toContain('Dejar de recibir novedades');
        expect(unsubscribePage(state('ok', null), 'tok')).toContain('lang="en"');
        // The token is escaped inside the address
        expect(unsubscribePage(state('ok'), 'a"b<c')).toContain('action="/email/unsubscribe/a%22b%3Cc"');
    });
});
