import fs from 'fs';
import os from 'os';
import path from 'path';
import nodemailer from 'nodemailer';
import { OutboxTransporter, DEFAULT_OUTBOX_DIR, fileNamePart } from '@TenshiJS/services/EmailServices/Transporters/OutboxTransporter';
import { htmlToPlainText, decodeEntities } from '@TenshiJS/services/EmailServices/PlainText';
import { buildFromHeader, emailAddress } from '@TenshiJS/services/EmailServices/EmailFrom';
import { SmtpTransporter, isSmtpConfigured } from '@TenshiJS/services/EmailServices/Transporters/SmtpTransporter';
import { ResendTransporter, RESEND_API_URL } from '@TenshiJS/services/EmailServices/Transporters/ResendTransporter';
import { LogTransporter } from '@TenshiJS/services/EmailServices/Transporters/LogTransporter';
import { BrevoTransporter, BREVO_API_URL, brevoSender } from '@TenshiJS/services/EmailServices/Transporters/BrevoTransporter';
import { EmailTransporterFactory } from '@TenshiJS/services/EmailServices/EmailTransporterFactory';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import ConfigManager from '@TenshiJS/config/ConfigManager';

const html = `<!doctype html><html><head><title>T</title><style>p{color:red}</style></head><body>
  <!-- hidden --><h1>Welcome&nbsp;Ana</h1><p>Your code: <b>123</b></p>
  <p><a href="https://app.example.com/activate?t=abc">Activate</a> or <a href="mailto:help@example.com">help@example.com</a></p>
  <ul><li>one</li><li>two</li></ul><img src="x.png" alt="Logo"><script>alert(1)</script></body></html>`;

describe('plain-text part', () => {
    it('keeps the words and the links, without markup, styles or scripts', () => {
        const text = htmlToPlainText(html);
        expect(text).toContain('Welcome Ana');
        expect(text).toContain('Your code: 123');
        expect(text).toContain('Activate: https://app.example.com/activate?t=abc');
        expect(text).toContain('help@example.com');
        expect(text).toContain('- one');
        expect(text).toContain('Logo');
        expect(text).not.toMatch(/<|>|color:red|alert|hidden/);
        expect(htmlToPlainText(null)).toBe('');
        expect(decodeEntities('&aacute;&#233;&#x41;&unknown;')).toBe('áéA&unknown;');
    });
});

describe('sender headers', () => {
    it('builds a From that cannot inject headers', () => {
        expect(buildFromHeader('no-reply@example.com')).toBe('no-reply@example.com');
        expect(buildFromHeader('App <no-reply@example.com>', 'Support')).toBe('"Support" <no-reply@example.com>');
        expect(buildFromHeader('no-reply@example.com', 'Evil\r\nBcc: x@example.com"<>')).toBe('"Evil Bcc: x@example.com" <no-reply@example.com>');
        expect(emailAddress('a@example.com')).toBe('a@example.com');
        expect(emailAddress('a@example.com, b@example.com')).toBeNull();
        expect(emailAddress('x\r\n@example.com')).toBeNull();
    });
});

describe('SMTP transporter', () => {
    it('needs a host', () => {
        expect(isSmtpConfigured({ HOST: 'smtp.example.com', PORT: 587, SECURE: false, AUTH_USER: '', AUTH_PASSWORD: '', EMAIL_FROM: '' })).toBe(true);
        expect(isSmtpConfigured({ HOST: '', PORT: 587, SECURE: false, AUTH_USER: 'u', AUTH_PASSWORD: 'p', EMAIL_FROM: '' })).toBe(false);
    });

    it('sends multipart emails (HTML and plain text) through nodemailer', async () => {
        const stream = nodemailer.createTransport({ streamTransport: true, buffer: true });
        const sendSpy = jest.spyOn(stream, 'sendMail');
        const smtp = new SmtpTransporter({ HOST: 'smtp.example.com', PORT: 587, SECURE: false, AUTH_USER: '', AUTH_PASSWORD: '', EMAIL_FROM: 'no-reply@example.com' }, stream);
        expect(await smtp.sendMail({ toMail: 'ana@example.com', subject: 'Hi', message: html, replyTo: 'help@example.com', fromName: 'App' })).toBe(true);

        const options: any = sendSpy.mock.calls[0][0];
        expect(options.from).toBe('"App" <no-reply@example.com>');
        expect(options.replyTo).toBe('help@example.com');
        expect(options.text).toContain('Welcome Ana');
        const raw = (await sendSpy.mock.results[0].value as any).message.toString();
        expect(raw).toContain('multipart/alternative');
    });

    it('answers false (and logs only the error text) when the server fails', async () => {
        const failing: any = { sendMail: async () => { throw new Error('connection refused'); } };
        const smtp = new SmtpTransporter({ HOST: 'smtp.example.com', PORT: 587, SECURE: false, AUTH_USER: '', AUTH_PASSWORD: '', EMAIL_FROM: 'no-reply@example.com' }, failing);
        expect(await smtp.sendMail({ toMail: 'a@example.com', subject: 's', message: '<p>x</p>' })).toBe(false);
    });
});

describe('Resend transporter', () => {
    const settings = { RESEND_API_KEY: 'test-key-not-real', EMAIL_FROM: 'App <no-reply@example.com>' };

    it('posts the email to the Resend API with the key in the header', async () => {
        const calls: any[] = [];
        const fetch = async (url: string, init: any) => { calls.push({ url, init }); return { ok: true, status: 200, text: async () => '{"id":"1"}' }; };
        const resend = new ResendTransporter(settings, fetch);
        expect(await resend.sendMail({ toMail: 'ana@example.com', subject: 'Hi', message: html, replyTo: 'help@example.com',
            attachments: [{ filename: 'a.txt', content: Buffer.from('abc') }] })).toBe(true);

        expect(calls[0].url).toBe(RESEND_API_URL);
        expect(calls[0].init.headers.Authorization).toBe('Bearer test-key-not-real');
        const body = JSON.parse(calls[0].init.body);
        expect(body).toEqual(expect.objectContaining({ from: 'App <no-reply@example.com>', to: ['ana@example.com'], subject: 'Hi', reply_to: 'help@example.com' }));
        expect(body.text).toContain('Welcome Ana');
        expect(body.attachments).toEqual([{ filename: 'a.txt', content: Buffer.from('abc').toString('base64') }]);
        // The key never travels in the body
        expect(calls[0].init.body).not.toContain('test-key-not-real');
    });

    it('answers false on an API error or a timeout', async () => {
        const refused = new ResendTransporter(settings, async () => ({ ok: false, status: 422, text: async () => '{"name":"validation_error"}' }));
        expect(await refused.sendMail({ toMail: 'a@example.com', subject: 's', message: 'x' })).toBe(false);

        const slow = new ResendTransporter(settings, (_url, init) => new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        }), 20);
        expect(await slow.sendMail({ toMail: 'a@example.com', subject: 's', message: 'x' })).toBe(false);
    });

    it('needs its API key', () => {
        expect(() => new ResendTransporter({ RESEND_API_KEY: '', EMAIL_FROM: 'x@example.com' })).toThrow('RESEND_API_KEY');
    });
});

describe('Brevo transporter (HTTP API v3, no SDK)', () => {
    const settings = { BREVO_API_KEY: 'test-key-not-real-brevo', EMAIL_FROM: 'App <no-reply@example.com>' };

    it('posts the email to the Brevo API with the key only in the api-key header', async () => {
        const calls: any[] = [];
        const fetch = async (url: string, init: any) => { calls.push({ url, init }); return { ok: true, status: 201, text: async () => '{"messageId":"<1@x>"}' }; };
        const brevo = new BrevoTransporter(settings, fetch);
        expect(brevo.name).toBe('brevo');
        expect(await brevo.sendMail({ toMail: 'ana@example.com', subject: 'Hi', message: html, replyTo: 'help@example.com', fromName: 'Support',
            attachments: [{ filename: 'a.txt', content: Buffer.from('abc') }, { filename: 'no-content.txt', path: '/tmp/x' }] })).toBe(true);

        expect(calls[0].url).toBe(BREVO_API_URL);
        expect(calls[0].init.method).toBe('POST');
        expect(calls[0].init.headers['api-key']).toBe('test-key-not-real-brevo');
        const body = JSON.parse(calls[0].init.body);
        expect(body).toEqual(expect.objectContaining({
            sender: { name: 'Support', email: 'no-reply@example.com' },
            to: [{ email: 'ana@example.com' }],
            subject: 'Hi',
            htmlContent: html,
            replyTo: { email: 'help@example.com' },
            attachment: [{ name: 'a.txt', content: Buffer.from('abc').toString('base64') }],
        }));
        expect(body.textContent).toContain('Welcome Ana');
        expect(calls[0].init.body).not.toContain('test-key-not-real-brevo');
    });

    it('reads the sender from EMAIL_FROM (bare address or "Name <address>")', () => {
        expect(brevoSender('no-reply@example.com')).toEqual({ email: 'no-reply@example.com' });
        expect(brevoSender('"Tenshi App" <no-reply@example.com>')).toEqual({ name: 'Tenshi App', email: 'no-reply@example.com' });
        expect(brevoSender('<no-reply@example.com>')).toEqual({ email: 'no-reply@example.com' });
        const plain = new BrevoTransporter({ ...settings, EMAIL_FROM: 'no-reply@example.com' }, async () => ({ ok: true, status: 201, text: async () => '' }));
        expect(plain.buildPayload({ toMail: 'a@example.com', subject: 's', message: '<p>x</p>', text: 'own text' }))
            .toEqual(expect.objectContaining({ sender: { email: 'no-reply@example.com' }, textContent: 'own text' }));
        expect(plain.buildPayload({ toMail: 'a@example.com', subject: 's', message: 'x', replyTo: 'not an address' })).not.toHaveProperty('replyTo');
    });

    it('answers false on an API error or a timeout (never throws)', async () => {
        const refused = new BrevoTransporter(settings, async () => ({ ok: false, status: 401, text: async () => '{"code":"unauthorized","message":"Key not found"}' }));
        expect(await refused.sendMail({ toMail: 'a@example.com', subject: 's', message: 'x' })).toBe(false);
        const broken = new BrevoTransporter(settings, async () => { throw new Error('ENOTFOUND'); });
        expect(await broken.sendMail({ toMail: 'a@example.com', subject: 's', message: 'x' })).toBe(false);
        const slow = new BrevoTransporter(settings, (_url, init) => new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        }), 20);
        expect(await slow.sendMail({ toMail: 'a@example.com', subject: 's', message: 'x' })).toBe(false);
    });

    it('needs its API key', () => {
        expect(() => new BrevoTransporter({ BREVO_API_KEY: '', EMAIL_FROM: 'x@example.com' })).toThrow('BREVO_API_KEY');
    });
});

describe('Outbox transporter (development)', () => {
    let dir: string;
    beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-outbox-')); });
    afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); jest.restoreAllMocks(); });

    it('saves each email as .html and .eml with a safe, sorted name, and logs no body', async () => {
        const outbox = new OutboxTransporter({ EMAIL_FROM: 'no-reply@example.com', OUTBOX_DIR: path.join(dir, 'nested', 'box') });
        const info = jest.spyOn(console, 'log').mockImplementation(() => undefined);
        const ok = await outbox.sendMail({
            toMail: 'Ana.Pérez+x@Example.com', subject: '../../Confirm your account: ¡hola!', message: html,
            replyTo: 'help@example.com', fromName: 'App', headers: { 'X-Test': 'yes' },
        });
        expect(ok).toBe(true);
        const files = fs.readdirSync(path.join(dir, 'nested', 'box')).sort();
        expect(files).toHaveLength(2);
        expect(files[0]).toMatch(/^\d{8}-\d{9}-\d{3}_ana\.perez-x-example\.com_confirm-your-account-hola\.eml$/);
        expect(files[1]).toBe(files[0].replace(/\.eml$/, '.html'));
        expect(files.join('')).not.toMatch(/[\\/ ]|\.\./);
        const base = path.join(dir, 'nested', 'box', files[1]);
        expect(fs.readFileSync(base, 'utf-8')).toBe(html);
        const eml = fs.readFileSync(base.replace(/\.html$/, '.eml'), 'utf-8');
        expect(eml).toContain('multipart/alternative');
        expect(eml).toContain('X-Test: yes');
        expect(eml).toContain('Reply-To: help@example.com');
        expect(eml).toContain('From: App <no-reply@example.com>');
        expect(info).not.toHaveBeenCalled();
    });

    it('keeps two emails of the same instant apart and works without headers, text or from', async () => {
        const outbox = new OutboxTransporter({ EMAIL_FROM: '', OUTBOX_DIR: dir });
        await outbox.sendMail({ toMail: 'a@example.com', subject: 's', message: '<p>one</p>', text: 'plain one' });
        await outbox.sendMail({ toMail: 'a@example.com', subject: 's', message: '<p>two</p>' });
        expect(fs.readdirSync(dir).filter(name => name.endsWith('.html'))).toHaveLength(2);
        const eml = fs.readdirSync(dir).filter(name => name.endsWith('.eml')).map(name => fs.readFileSync(path.join(dir, name), 'utf-8')).join('\n');
        expect(eml).toContain('plain one');
        expect(eml).toContain('no-reply@example.com');
    });

    it('answers false (and writes nothing) when the folder cannot be written', async () => {
        const blocker = path.join(dir, 'file');
        fs.writeFileSync(blocker, 'x');
        const outbox = new OutboxTransporter({ EMAIL_FROM: 'no-reply@example.com', OUTBOX_DIR: path.join(blocker, 'box') });
        expect(await outbox.sendMail({ toMail: 'a@example.com', subject: 's', message: 'x' })).toBe(false);
    });

    it('makes file name parts safe', () => {
        expect(fileNamePart('Ñandú <b>X</b>!!', 10)).toBe('nandu-b-x');
        expect(fileNamePart('...', 10)).toBe('x');
        expect(fileNamePart(undefined as any, 10)).toBe('x');
        expect(fileNamePart('a..b', 10)).toBe('a.b');
    });
});

describe('transporter factory', () => {
    const email = ConfigManager.getInstance().getConfig().EMAIL;
    const original = { ...email };
    afterEach(() => { Object.assign(email, original); EmailService.resetInstance(); LogTransporter.resetWarningForTests(); jest.restoreAllMocks(); });

    it('never sends by surprise: a provider without settings becomes the log transporter', () => {
        jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        Object.assign(email, { PROVIDER: 'smtp', HOST: '', AUTH_USER: '', AUTH_PASSWORD: '' });
        expect(EmailTransporterFactory.createEmailTransporter()).toBeInstanceOf(LogTransporter);
        Object.assign(email, { PROVIDER: 'resend', RESEND_API_KEY: '' });
        expect(EmailTransporterFactory.createEmailTransporter()).toBeInstanceOf(LogTransporter);
        Object.assign(email, { PROVIDER: 'brevo', BREVO_API_KEY: '' });
        expect(EmailTransporterFactory.createEmailTransporter()).toBeInstanceOf(LogTransporter);
        expect(EmailTransporterFactory.createEmailTransporter('log')).toBeInstanceOf(LogTransporter);
        expect(() => EmailTransporterFactory.createEmailTransporter('carrier-pigeon')).toThrow('not supported');
        // No provider is built in: a well-known name alone is not a configuration
        expect(() => EmailTransporterFactory.createEmailTransporter('webmail')).toThrow('use smtp, brevo, resend, log or outbox');
    });

    it('warns once, when it is created (at startup), saying which key is missing and never its value', () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        LogTransporter.resetWarningForTests();
        Object.assign(email, { PROVIDER: 'brevo', BREVO_API_KEY: '' });
        const transporter = EmailTransporterFactory.createEmailTransporter() as LogTransporter;
        EmailTransporterFactory.createEmailTransporter();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0][0])).toContain('EMAIL.BREVO_API_KEY is empty (TENSHI_EMAIL_BREVO_API_KEY)');
        expect(transporter.reason).toContain('BREVO_API_KEY');
    });

    it('builds the configured provider', () => {
        Object.assign(email, { PROVIDER: 'smtp', HOST: 'smtp.example.com', PORT: 2525 });
        expect(EmailTransporterFactory.createEmailTransporter()).toBeInstanceOf(SmtpTransporter);
        Object.assign(email, { PROVIDER: 'resend', RESEND_API_KEY: 'test-key-not-real' });
        expect(EmailTransporterFactory.createEmailTransporter()).toBeInstanceOf(ResendTransporter);
        Object.assign(email, { PROVIDER: 'brevo', BREVO_API_KEY: 'test-key-not-real' });
        expect(EmailTransporterFactory.createEmailTransporter()).toBeInstanceOf(BrevoTransporter);
        // Brevo's SMTP relay is just another SMTP host
        Object.assign(email, { PROVIDER: 'smtp', HOST: 'smtp-relay.brevo.com', PORT: 587, AUTH_USER: 'login', AUTH_PASSWORD: 'test-smtp-key' });
        expect(EmailTransporterFactory.createEmailTransporter()).toBeInstanceOf(SmtpTransporter);
    });

    it('builds the outbox transporter with its folder (and the default one)', () => {
        Object.assign(email, { PROVIDER: 'outbox', OUTBOX_DIR: './.tmp-test/outbox-factory' });
        const outbox = EmailTransporterFactory.createEmailTransporter() as OutboxTransporter;
        expect(outbox).toBeInstanceOf(OutboxTransporter);
        expect(outbox.dir).toBe(path.resolve('./.tmp-test/outbox-factory'));
        expect(new OutboxTransporter({ EMAIL_FROM: '', OUTBOX_DIR: '' }).dir).toBe(path.resolve(DEFAULT_OUTBOX_DIR));
    });

    it('the email service never throws and can use the application transporter', async () => {
        const service = EmailService.getInstance();
        EmailService.useTransporter({ name: 'custom', sendMail: async () => { throw new Error('boom'); } });
        expect(service.getTransporterName()).toBe('custom');
        expect(await service.sendEmail({ toMail: 'a@example.com', subject: 's', message: 'x' })).toBe(false);
        const log = new LogTransporter();
        EmailService.useTransporter(log);
        expect(await service.sendEmail({ toMail: 'a@example.com', subject: 's', message: 'x' })).toBe(true);
        expect(log.sent).toBe(1);
    });
});
