import fs from 'fs';
import os from 'os';
import path from 'path';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { emailLinkAdvice } from '@TenshiJS/config/ConfigCheck';
import { allEmailDefinitions, emailDefinition, registerEmailDefinition, renderEmail } from '@TenshiJS/services/EmailServices/EmailCatalog';
import { emailLink } from '@TenshiJS/services/EmailServices/EmailLinks';
import { contrastRatio, findBrandProblems, pickTextColor, resolveBrand } from '@TenshiJS/services/EmailServices/Layout/EmailBrand';
import { writeEmailPreview } from '@TenshiJS/services/EmailServices/EmailPreview';
import { noticePreviews } from '@TenshiJS/builtin/notification/utils/NoticePreviews';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { sendTemplatedEmail } from '@TenshiJS/services/EmailServices/SendTemplatedEmail';
import { sendAccountEmail } from '@TenshiJS/builtin/auth/services/SecurityEmails';
import { acceptsJson } from '@TenshiJS/utils/acceptsJson';
import { SUPPORTED_LANGUAGES } from '@TenshiJS/i18n/Languages';

/*
    The emails of the catalog (no database, no network): each one is built with its subject, its button, its link to the
    front end and its plain text, in the five languages; the automatic contrast of the button; the links in the modes "frontend"
    and "backend"; the check of the configuration; and the preview.
*/

const config: any = ConfigManager.getInstance().getConfig();
const original = JSON.parse(JSON.stringify({ links: config.EMAIL.LINKS, brand: config.EMAIL.BRAND, front: config.COMPANY.FRONT_END_HOST, back: config.COMPANY.BACKEND_HOST }));

afterEach(() => {
    config.EMAIL.LINKS = JSON.parse(JSON.stringify(original.links));
    config.EMAIL.BRAND = JSON.parse(JSON.stringify(original.brand));
    config.COMPANY.FRONT_END_HOST = original.front;
    config.COMPANY.BACKEND_HOST = original.back;
    jest.restoreAllMocks();
});

describe('every email of the catalog', () => {
    const definitions = allEmailDefinitions();

    it('has the 22 emails of the groups account, password, email, security, privacy, organization, billing and news', () => {
        expect(definitions.map(def => def.id).sort()).toEqual([
            'accountCreatedByAdminEmail', 'accountDeletedEmail', 'accountLockedEmail', 'dataExportReadyEmail', 'emailChangeConfirmEmail',
            'emailChangeRequestedEmail', 'emailChangedEmail', 'forgotPasswordEmail', 'newDeviceLoginEmail', 'newsEmail', 'notificationEmail', 'oauthLinkedEmail',
            'organizationInvitationEmail', 'passwordChangedEmail', 'paymentReceiptEmail', 'recoverUserByEmail', 'recoveryCodesRegeneratedEmail', 'registerEmail',
            'registerExistingEmail', 'twoFactorDisabledEmail', 'twoFactorEnabledEmail', 'welcomeEmail',
        ].sort());
        expect(new Set(definitions.map(def => def.category))).toEqual(new Set(['transactional', 'news']));
    });

    for (const language of SUPPORTED_LANGUAGES) {
        for (const definition of definitions) {
            it(`${definition.id} (${language}): subject, title, button with the link to the front end, plain text and no script`, () => {
                const email = renderEmail(definition.id, language, definition.sample);
                expect(email.subject.trim()).not.toBe('');
                expect(email.subject).not.toContain('{{');
                expect(email.html).toContain(`lang="${language}"`);
                expect(email.html).not.toMatch(/<script/i);
                expect(email.html).not.toContain('{{');
                expect(email.text.trim()).not.toBe('');
                expect(email.text).not.toMatch(/<[a-z]/i);
                expect(email.category).toBe(definition.category);
                if (definition.link && definition.link !== 'login' && definition.link !== 'forgot_password') {
                    expect(email.url).toContain(config.COMPANY.FRONT_END_HOST.replace(/\/+$/, ''));
                    expect(email.url).toContain('sample-token');
                }
                if (email.url !== '') {
                    expect(email.html).toContain(`href="${email.url.replace(/&/g, '&amp;')}"`);
                    expect(email.text).toContain(email.url);
                }
                // The email of the news carries the one-click unsubscribe
                if (definition.category === 'news') {
                    expect(email.headers?.['List-Unsubscribe']).toBeDefined();
                    expect(email.html).toContain('/unsubscribe/');
                } else {
                    expect(email.headers).toBeUndefined();
                }
            });
        }
    }

    it('2.1s: Chinese and Japanese name the fonts of the device for their letters; any form of a tag works', () => {
        expect(renderEmail('welcomeEmail', 'zh-Hans', { userName: 'Ana' }).html).toContain('lang="zh-CN"');
        // The fonts of the language go first: the same character is drawn differently in Chinese and in Japanese
        const order = (language: string) => {
            const html = renderEmail('welcomeEmail', language, { userName: 'Ana' }).html;
            return ['Arial', 'PingFang SC', 'Hiragino Sans'].map(font => ({ font, at: html.indexOf(font) })).sort((a, b) => a.at - b.at).map(item => item.font);
        };
        expect(order('zh-CN').indexOf('PingFang SC')).toBeLessThan(order('zh-CN').indexOf('Hiragino Sans'));
        expect(order('ja').indexOf('Hiragino Sans')).toBeLessThan(order('ja').indexOf('PingFang SC'));
        expect(order('en')[0]).toBe('Arial');
        expect(renderEmail('welcomeEmail', 'pt_br', { userName: 'Ana' }).html).toContain('lang="pt-BR"');
        const subjects = SUPPORTED_LANGUAGES.map(language => renderEmail('passwordChangedEmail', language, { userName: 'Ana' }).subject);
        expect(new Set(subjects).size).toBe(SUPPORTED_LANGUAGES.length);
    });

    it('uses the language of the server when none is given, and English when there are no messages for it', () => {
        expect(renderEmail('welcomeEmail', null, { userName: 'Ana' }).html).toContain(`lang="${config.SERVER.DEFAULT_LANGUAGE || 'en'}"`);
        expect(renderEmail('welcomeEmail', 'xx', { userName: 'Ana' }).subject).toBe(renderEmail('welcomeEmail', 'en', { userName: 'Ana' }).subject);
    });

    it('an unknown email is an error; an email an application registers can replace one', () => {
        expect(() => renderEmail('doesNotExist', 'en')).toThrow('Unknown email');
        expect(emailDefinition('doesNotExist')).toBeUndefined();
        registerEmailDefinition({ id: 'notificationEmail', group: 'account', category: 'transactional', freeText: true, sample: {} });
        expect(emailDefinition('notificationEmail')?.freeText).toBe(true);
    });

    it('escapes the data of the user in the HTML and keeps the subject readable', () => {
        const email = renderEmail('notificationEmail', 'en', {
            userName: '<b>Ana</b>', emailSubject: 'Hello <World> & "co"', emailContent: 'Line one\n\nLine <two>\nsame paragraph',
            buttonLabel: 'Open <it>', buttonUrl: 'https://example.com/a?b=1&c=2',
        });
        expect(email.subject).toBe('Hello <World> & "co"');
        expect(email.html).not.toContain('<b>Ana</b>');
        expect(email.html).toContain('&lt;b&gt;Ana&lt;/b&gt;');
        expect(email.html).toContain('Line &lt;two&gt;<br />same paragraph');
        expect(email.html).toContain('Open &lt;it&gt;');
        expect(email.url).toBe('https://example.com/a?b=1&c=2');
    });

    it('never builds a button for an address that is not http(s)', () => {
        const email = renderEmail('notificationEmail', 'en', { emailSubject: 'S', emailContent: 'C', buttonLabel: 'Go', buttonUrl: 'javascript:alert(1)' });
        expect(email.url).toBe('');
        expect(email.html).not.toContain('javascript:');
        const withUrl = renderEmail('notificationEmail', 'en', { emailSubject: 'S', emailContent: 'C', buttonLabel: 'Go', url: 'https://example.com/ok' });
        expect(withUrl.url).toBe('https://example.com/ok');
    });

    it('the dark and light schemes are fixed and the automatic one carries the media query', () => {
        const auto = renderEmail('welcomeEmail', 'en', { userName: 'Ana' });
        expect(auto.html).toContain('prefers-color-scheme: dark');
        const dark = renderEmail('welcomeEmail', 'en', { userName: 'Ana' }, { scheme: 'dark' });
        const light = renderEmail('welcomeEmail', 'en', { userName: 'Ana' }, { scheme: 'light' });
        expect(dark.html).not.toBe(light.html);
    });

    it('a message of news without a user has no unsubscribe', () => {
        const news = renderEmail('newsEmail', 'en', { emailSubject: 'S', emailContent: 'C' });
        expect(news.headers).toBeUndefined();
        expect(news.html).not.toContain('/unsubscribe/');
    });
});

describe('the color of the button text', () => {
    it('is the near-black or the white, the one with more contrast (WCAG)', () => {
        for (const accent of ['#38BDF8', '#FFFFFF', '#000000', '#7C3AED', '#FACC15', '#0B1220', '#DC2626']) {
            const chosen = pickTextColor(accent).toUpperCase();
            const other = chosen === '#FFFFFF' ? '#04121C' : '#FFFFFF';
            expect(['#04121C', '#FFFFFF']).toContain(chosen);
            expect(contrastRatio(accent, chosen)).toBeGreaterThanOrEqual(contrastRatio(accent, other));
        }
        expect(pickTextColor('#38BDF8').toUpperCase()).toBe('#04121C');
        expect(pickTextColor('#0B1220').toUpperCase()).toBe('#FFFFFF');
    });

    it('"auto" follows the accent in the email; a fixed color is kept', () => {
        config.EMAIL.BRAND = { ...config.EMAIL.BRAND, ACCENT: '#0B1220', ACCENT_TEXT: 'auto' };
        expect(resolveBrand().accentText.toUpperCase()).toBe('#FFFFFF');
        config.EMAIL.BRAND = { ...config.EMAIL.BRAND, ACCENT: '#0B1220', ACCENT_TEXT: '#F0F0F0' };
        expect(resolveBrand().accentText.toUpperCase()).toBe('#F0F0F0');
    });

    it('the brand has defaults and its own name, logo and footer', () => {
        config.EMAIL.BRAND = { NAME: '', LOGO_URL: 'not-an-address', ACCENT: 'red', ACCENT_TEXT: 'auto', HEADER_BACKGROUND: 'nope', FOOTER_TEXT: '' };
        const fallback = resolveBrand();
        expect(fallback.logoUrl).toBe('');
        expect(fallback.accent.toUpperCase()).toBe('#38BDF8');
        expect(fallback.headerBackground.toUpperCase()).toBe('#05070A');
        config.EMAIL.BRAND = { ...config.EMAIL.BRAND, NAME: 'Acme', LOGO_URL: 'https://example.com/logo.png', FOOTER_TEXT: 'Acme Inc.' };
        const own = resolveBrand();
        expect(own.name).toBe('Acme');
        const html = renderEmail('welcomeEmail', 'en', { userName: 'Ana' }).html;
        expect(html).toContain('https://example.com/logo.png');
        expect(html).toContain('Acme Inc.');
    });

    it('config check: bad colors, a bad contrast and a bad logo are problems; the defaults are not', () => {
        expect(findBrandProblems(config)).toEqual([]);
        expect(findBrandProblems({})).toEqual([]);
        const problems = findBrandProblems({ EMAIL: { BRAND: { ACCENT: 'blue', HEADER_BACKGROUND: '#12', ACCENT_TEXT: 'dark', LOGO_URL: 'logo.png' } } });
        expect(problems).toHaveLength(4);
        expect(findBrandProblems({ EMAIL: { BRAND: { ACCENT: '#FFFF00', HEADER_BACKGROUND: '#000000', ACCENT_TEXT: '#FFFFFF', LOGO_URL: '' } } })[0]).toContain('contrast');
        expect(findBrandProblems({ EMAIL: { BRAND: { ACCENT: '#000000', HEADER_BACKGROUND: '#000000', ACCENT_TEXT: '#FFFFFF' } } })).toEqual([]);
    });
});

describe('the links of the emails', () => {
    it('frontend mode (the default): COMPANY.FRONT_END_HOST plus the path of EMAIL.LINKS, with the token encoded', () => {
        config.COMPANY.FRONT_END_HOST = 'https://app.example.com/';
        expect(config.EMAIL.LINKS.MODE).toBe('frontend');
        expect(emailLink('confirm_account', 'a b')).toBe('https://app.example.com/confirm/a%20b');
        expect(emailLink('recover_user', 't')).toBe('https://app.example.com/confirm/t');
        expect(emailLink('reset_password', 't')).toBe('https://app.example.com/reset-password/t');
        expect(emailLink('confirm_email', 't')).toBe('https://app.example.com/confirm-email/t');
        expect(emailLink('accept_invitation', 't')).toBe('https://app.example.com/accept-invitation/t');
        expect(emailLink('forgot_password')).toBe('https://app.example.com/forgot-password');
        expect(emailLink('unsubscribe', '')).toBe('');
        expect(emailLink('unsubscribe', '15')).toMatch(/^https:\/\/app\.example\.com\/unsubscribe\/.+/);
    });

    it('the paths are configurable and the login link can be its own', () => {
        config.COMPANY.FRONT_END_HOST = 'https://app.example.com';
        config.EMAIL.LINKS = { ...config.EMAIL.LINKS, RESET_PASSWORD: 'recover?t={token}', LOGIN: 'https://app.example.com/signin' };
        expect(emailLink('reset_password', 'x')).toBe('https://app.example.com/recover?t=x');
        expect(emailLink('login')).toBe('https://app.example.com/signin');
    });

    it('backend mode: the links of 2.0 (the routes of the server) for a project without front end', () => {
        config.COMPANY.BACKEND_HOST = 'https://api.example.com/';
        config.COMPANY.FRONT_END_HOST = 'https://app.example.com/';
        config.EMAIL.LINKS = { ...config.EMAIL.LINKS, MODE: 'backend' };
        expect(emailLink('confirm_account', 't')).toBe('https://api.example.com/confirmation_register/t');
        expect(emailLink('recover_user', 't')).toBe('https://api.example.com/active_user/t');
        expect(emailLink('confirm_email', 't')).toBe('https://api.example.com/me/email/confirm/t');
        expect(emailLink('reset_password', 't')).toBe('https://app.example.com/' + config.COMPANY.RESET_PASSWORD_URL + 't');
        expect(emailLink('accept_invitation', 't')).toContain('https://app.example.com/accept-invitation/t');
        expect(emailLink('unsubscribe', '')).toBe('');
        expect(emailLink('unsubscribe', '15')).toContain('https://');
        expect(emailLink('forgot_password')).toBe(config.COMPANY.LOGIN_URL);
        const email = renderEmail('registerEmail', 'en', { userName: 'Ana', token: 'abc' });
        expect(email.url).toBe('https://api.example.com/confirmation_register/abc');
    });

    it('config check warns about a front end that is not an address and a path without {token}', () => {
        expect(emailLinkAdvice({ EMAIL: {} } as any)).toEqual([]);
        const bad = emailLinkAdvice({
            COMPANY: { FRONT_END_HOST: '' },
            EMAIL: { LINKS: { MODE: 'frontend', CONFIRM_ACCOUNT: '/confirm', RESET_PASSWORD: '/r/{token}', CONFIRM_EMAIL: '/c/{token}', UNSUBSCRIBE: '/u/{token}', ACCEPT_INVITATION: '/a/{token}' } },
        } as any);
        expect(bad).toHaveLength(2);
        expect(emailLinkAdvice({ COMPANY: { FRONT_END_HOST: '' }, EMAIL: { LINKS: { MODE: 'backend', CONFIRM_ACCOUNT: '/confirm' } } } as any)).toEqual([]);
        expect(emailLinkAdvice(config)).toEqual([]);
    });
});

describe('sending', () => {
    it('sendTemplatedEmail sends the HTML with the category and, for news, the unsubscribe headers', async () => {
        const sent: any[] = [];
        jest.spyOn(EmailService, 'getInstance').mockReturnValue({ sendEmail: async (mail: any) => { sent.push(mail); return true; } } as any);
        expect(await sendTemplatedEmail('welcomeEmail', 'ana@example.com', 'es', { userName: 'Ana' })).toBe(true);
        expect(await sendTemplatedEmail('newsEmail', 'ana@example.com', 'en', { userId: '5', emailSubject: 'S', emailContent: 'C' })).toBe(true);
        expect(sent[0]).toEqual(expect.objectContaining({ toMail: 'ana@example.com', category: 'transactional', attachments: [] }));
        expect(sent[0].headers).toBeUndefined();
        expect(sent[1].category).toBe('news');
        expect(sent[1].headers['List-Unsubscribe']).toBeDefined();
    });

    it('sendAccountEmail greets by name and never throws (no address, unknown email, failing transport)', async () => {
        const sent: any[] = [];
        const send = jest.spyOn(EmailService, 'getInstance').mockReturnValue({ sendEmail: async (mail: any) => { sent.push(mail); return true; } } as any);
        expect(await sendAccountEmail({ email: 'ana@example.com', first_name: 'Ana', last_name: 'Ejemplo', language: 'en' }, 'twoFactorEnabledEmail')).toBe(true);
        expect(sent[0].message).toContain('Ana Ejemplo');
        expect(await sendAccountEmail({ email: 'ana@example.com' }, 'welcomeEmail')).toBe(true);
        expect(await sendAccountEmail({ email: '' }, 'welcomeEmail')).toBe(false);
        expect(await sendAccountEmail({ email: 'ana@example.com' }, 'doesNotExist')).toBe(false);
        send.mockReturnValue({ sendEmail: async () => { throw new Error('down'); } } as any);
        expect(await sendAccountEmail({ email: 'ana@example.com' }, 'welcomeEmail')).toBe(false);
    });
});

describe('acceptsJson', () => {
    const request = (accept?: string) => ({ accepts: (types: string[]) => {
        if (accept === undefined) return types[0];
        return accept.includes('application/json') ? 'json' : 'html';
    } }) as any;

    it('is true only when the client asks for JSON', () => {
        expect(acceptsJson(request('application/json'))).toBe(true);
        expect(acceptsJson(request('text/html'))).toBe(false);
        expect(acceptsJson(request())).toBe(false);
    });
});

describe('the preview of the emails', () => {
    it('writes every email, in each language, light and dark, with its text and an index.html (no database, no network)', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-preview-'));
        try {
            const result = writeEmailPreview({ outDir: path.join(dir, 'out') });
            const count = allEmailDefinitions().length;
            expect(result.emails).toBe(count);
            expect([...result.languages].sort()).toEqual([...SUPPORTED_LANGUAGES].sort());
            // 2.1p.2: the billing notices, in the same languages
            expect(result.notices).toBe(noticePreviews().length);
            // Per email (and per notice) and language: light, dark and text; and the index
            expect(result.files).toHaveLength((count + result.notices) * result.languages.length * 3 + 1);
            for (const file of result.files) expect(fs.existsSync(path.join(dir, 'out', file))).toBe(true);
            const index = fs.readFileSync(path.join(dir, 'out', 'index.html'), 'utf8');
            expect(index).toContain('welcomeEmail.en.light.html');
            expect(index).toContain('welcomeEmail.es.dark.html');
            expect(index).toContain('newsEmail');
            expect(fs.readFileSync(path.join(dir, 'out', 'welcomeEmail.es.txt'), 'utf8')).toContain('Hola');
            for (const id of ['notice-subscription-activated', 'notice-subscription-changed', 'notice-subscription-change-scheduled', 'notice-subscription-canceled',
                              'notice-subscription-resumed', 'notice-subscription-ended', 'notice-payment-refunded']) {
                expect(index).toContain(`${id}.es.light.html`);
            }
            expect(fs.readFileSync(path.join(dir, 'out', 'notice-subscription-activated.es.txt'), 'utf8')).toContain('está activo');
            expect(fs.readFileSync(path.join(dir, 'out', 'notice-payment-refunded.en.txt'), 'utf8')).toContain('R-2026-000123');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('can write only some languages', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-preview-'));
        try {
            const result = writeEmailPreview({ outDir: dir, languages: ['es'] });
            expect(result.languages).toEqual(['es']);
            expect(writeEmailPreview({ outDir: path.join(dir, 'ja'), languages: ['ja-JP'] }).languages).toEqual(['ja']);
            expect(fs.readFileSync(path.join(dir, 'ja', 'notice-subscription-activated.ja.txt'), 'utf8')).toContain('有効');
            expect(fs.existsSync(path.join(dir, 'welcomeEmail.en.light.html'))).toBe(false);
            expect(writeEmailPreview({ outDir: dir, languages: [] }).languages.length).toBeGreaterThan(1);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
