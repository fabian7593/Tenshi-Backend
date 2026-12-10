/**
 * A4: the notification email goes to the user who receives it (before, to a fixed personal
 * address) and uses user.first_name / last_name (user.name does not exist and broke the build).
 */
const sendEmail = jest.fn(async () => undefined);
const rows: Record<string, any> = {};

jest.mock('@TenshiJS/generics/Repository/GenericRepository', () => {
    return {
        __esModule: true,
        default: class FakeGenericRepository {
            private readonly name: string;
            constructor(target: any) { this.name = target?.name; }
            async findAll() { return this.name === 'Notification' ? rows.versions ?? [rows.notification] : []; }
            async findById(id: string) { return this.name === 'User' ? rows.users[id] ?? null : null; }
            async add(entity: any) { return { id: 10, ...entity }; }
        },
    };
});

jest.mock('@TenshiJS/services/EmailServices/EmailService', () => ({
    __esModule: true,
    default: { getInstance: () => ({ sendEmail }) },
}));

// The preferences of the receiver (notification_channels, language), controlled by each test
const preferences = { channels: {} as Record<string, string[]>, language: null as string | null };
jest.mock('@TenshiJS/preferences/PreferenceService', () => {
    const { channelAllowed } = jest.requireActual('@TenshiJS/preferences/PreferenceRegistry');
    return {
        PreferenceService: class {
            async allowsChannel(_userId: string, code: string, channel: string) { return channelAllowed(preferences.channels, code, channel); }
            async languageOf() { return preferences.language; }
        },
    };
});

import { sendEmailAndUserNotification } from '@TenshiJS/builtin/notification/utils/NotificationUtils';
import * as templates from '@TenshiJS/utils/htmlTemplateUtils';

describe('sendEmailAndUserNotification', () => {
    beforeEach(() => {
        sendEmail.mockClear();
        preferences.channels = {};
        preferences.language = null;
        rows.versions = null;
        rows.notification = {
            code: 'WELCOME', language: 'en', required_send_email: true, text_from_email_message_json: false,
            email_template: null, subject: 'Welcome', email_message: 'Hello there'
        };
        rows.users = { 'u-1': { id: 'u-1', first_name: 'Ana', last_name: 'Ejemplo', email: 'ana@example.com', language: 'en' } };
    });

    it('sends the email to the receiving user, with their name, in the design of the brand', async () => {
        const render = jest.spyOn(templates, 'getEmailTemplate');
        const saved = await sendEmailAndUserNotification({ notification: 'WELCOME', user_receive: 'u-1' }, {});
        expect(sendEmail).toHaveBeenCalledTimes(1);
        const options: any = (sendEmail.mock.calls[0] as any[])[0];
        expect(options.toMail).toBe('ana@example.com');
        expect(options.subject).toBe('Welcome');
        expect(options.message).toContain('Hello there');
        expect(options.message).toContain('Ana Ejemplo');
        expect(options.message).toContain('lang="en"');
        expect(options.category).toBe('transactional');
        // The default template is an email of the catalog, not an HTML file
        expect(render).not.toHaveBeenCalled();
        render.mockRestore();
        // The relations are saved as objects (the way TypeORM saves a ManyToOne)
        expect(saved).toEqual(expect.objectContaining({ id: 10, notification: { code: 'WELCOME' }, user_receive: { id: 'u-1' }, user_send: null }));
    });

    it('does not send anything when the user does not exist or the notification has no email', async () => {
        await sendEmailAndUserNotification({ notification: 'WELCOME', user_receive: 'missing' }, {});
        rows.notification.required_send_email = false;
        await sendEmailAndUserNotification({ notification: 'WELCOME', user_receive: 'u-1' }, {});
        expect(sendEmail).not.toHaveBeenCalled();
    });

    it('respects the channels the user chose for each kind of notification (and "*" for the others)', async () => {
        preferences.channels = { WELCOME: ['in_app'] };
        const inAppOnly = await sendEmailAndUserNotification({ notification: 'WELCOME', user_receive: 'u-1' }, {});
        expect(sendEmail).not.toHaveBeenCalled();
        expect(inAppOnly).toEqual(expect.objectContaining({ id: 10 }));

        preferences.channels = { '*': ['email'] };
        const emailOnly = await sendEmailAndUserNotification({ notification: 'WELCOME', user_receive: 'u-1' }, {});
        expect(sendEmail).toHaveBeenCalledTimes(1);
        // No in-app channel: nothing is stored
        expect(emailOnly).toBeNull();
    });

    it('uses the language of the preferences over the one of the account', async () => {
        preferences.language = 'es';
        await sendEmailAndUserNotification({ notification: 'WELCOME', user_receive: 'u-1' }, {});
        const options: any = (sendEmail.mock.calls[0] as any[])[0];
        expect(options.message).toContain('lang="es"');
    });

    it('sends the version of the template in the language of the person, else the one of the default language, else the oldest', async () => {
        const version = (language: string, subject: string) => ({ ...rows.notification, language, subject, email_message: `${subject}!`, notification_message: `short ${subject}` });
        rows.versions = [version('es', 'Hola'), version('en', 'Hello'), version('ja', 'こんにちは')];
        const subjectFor = async (language: string | null, forced: any = null) => {
            sendEmail.mockClear();
            preferences.language = language;
            const saved: any = await sendEmailAndUserNotification({ notification: 'WELCOME', user_receive: 'u-1' }, {}, forced);
            const options: any = (sendEmail.mock.calls[0] as any[])[0];
            // The stored notification takes the texts of the same version
            expect(saved).toEqual(expect.objectContaining({ subject: options.subject, notification_message: `short ${options.subject}` }));
            return options.subject;
        };
        expect(await subjectFor('ja')).toBe('こんにちは');
        expect(await subjectFor('es')).toBe('Hola');
        expect(await subjectFor('pt-BR')).toBe('Hello');
        // A test of one version says its language, whatever the person reads
        expect(await subjectFor('ja', 'es')).toBe('Hola');
        rows.versions = [version('es', 'Hola'), version('zh-CN', '你好')];
        expect(await subjectFor('pt-BR')).toBe('Hola');
    });

    it('sends nothing when no version of the code is left and the caller gives no text', async () => {
        rows.versions = [];
        expect(await sendEmailAndUserNotification({ notification: 'GONE', user_receive: 'u-1' }, {})).toBeNull();
        expect(sendEmail).not.toHaveBeenCalled();
    });

    it('a template of the project that is not in the catalog is still an HTML file with variables', async () => {
        rows.notification.email_template = 'projectOwnTemplate';
        const render = jest.spyOn(templates, 'getEmailTemplate').mockReturnValue('<p>own template</p>');
        preferences.language = 'es';
        await sendEmailAndUserNotification({ notification: 'WELCOME', user_receive: 'u-1' }, { extra: 1, skipped: null });
        expect(render).toHaveBeenCalledWith('projectOwnTemplate', 'es', expect.objectContaining({ userName: 'Ana Ejemplo' }));
        const options: any = (sendEmail.mock.calls[0] as any[])[0];
        expect(options.message).toBe('<p>own template</p>');
        expect(options.category).toBeUndefined();
        render.mockRestore();
    });

    it('turns the variables into the strings the catalog needs (the ones without value are left out)', async () => {
        await sendEmailAndUserNotification({ notification: 'WELCOME', user_receive: 'u-1' }, { buttonLabel: 'Open', buttonUrl: 'https://example.com/x', skipped: null, gone: undefined });
        const options: any = (sendEmail.mock.calls[0] as any[])[0];
        expect(options.message).toContain('https://example.com/x');
    });
});
