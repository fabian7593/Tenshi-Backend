import RequestIdMiddleware from '@TenshiJS/middlewares/RequestIdMiddleware';
import { requireFeature } from '@TenshiJS/middlewares/FeatureFlagMiddleware';
import { PrivacyRegistry, privacyRegistry, registerPrivacyHandler } from '@TenshiJS/privacy/PrivacyRegistry';
import { auditRowOf } from '@TenshiJS/audit/AuditRecorder';
import { auditedEvents, registerAuditSubscribers } from '@TenshiJS/audit/AuditSubscribers';
import { EventBus } from '@TenshiJS/events/EventBus';
import { registerConfigReactions } from '@TenshiJS/config/ConfigReactions';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { OAuthProviderFactory } from '@TenshiJS/oauth/OAuthProviderFactory';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { getFileStorage, refreshFileStorageFromConfig, setFileStorage } from '@TenshiJS/services/FileStorage/FileStorageFactory';
import { auditFilters } from '@TenshiJS/builtin/audit/validations/AuditFilters';
import { deviceKeyOf, deviceWords } from '@TenshiJS/utils/deviceWords';
import { plainIp } from '@TenshiJS/utils/httpUtils';
import AuditLogDTO from '@TenshiJS/builtin/audit/dtos/AuditLogDTO';
import UserNotificationDTO from '@TenshiJS/builtin/notification/dtos/UserNotificationDTO';
import NotificationDTO from '@TenshiJS/builtin/notification/dtos/NotificationDTO';
import { parseConsent, parseConsentList, isKnownConsentType } from '@TenshiJS/builtin/privacy/validations/ConsentValidations';
import { fakeRequest, fakeResponse } from '../support/http';
import { sessionEndNotice } from '@TenshiJS/security/SessionActivity';

describe('why a session ended, for its sign-in page', () => {
    it('tells only what the person did or what was done to their account', () => {
        expect(sessionEndNotice('revoked_by_user')).toBe('session_closed');
        expect(sessionEndNotice('logout_all')).toBe('session_closed');
        expect(sessionEndNotice('revoked_by_admin')).toBe('session_closed_by_admin');
        expect(sessionEndNotice('password_reset')).toBe('password_changed');
        expect(sessionEndNotice('account_suspended')).toBe('account_suspended');
        // A sign-out of this device, or what the web already tells another way, carries no reason
        expect(sessionEndNotice('logout')).toBeNull();
        expect(sessionEndNotice('organization_switched')).toBeNull();
        expect(sessionEndNotice('toString')).toBeNull();
        expect(sessionEndNotice(null)).toBeNull();
    });
});

describe('RequestIdMiddleware', () => {
    it('keeps a safe X-Request-Id of the client, and makes one otherwise', () => {
        const res: any = fakeResponse();
        const next = jest.fn();
        RequestIdMiddleware(fakeRequest({ headers: { 'x-request-id': 'front-1234:abc' } } as any), res, next);
        expect(res.locals.requestId).toBe('front-1234:abc');
        expect(res.headers['x-request-id']).toBe('front-1234:abc');
        expect(next).toHaveBeenCalled();

        for (const unsafe of ['short', 'has spaces and more', 'x'.repeat(65), 'a"b\'c<d>e']) {
            const other: any = fakeResponse();
            RequestIdMiddleware(fakeRequest({ headers: { 'x-request-id': unsafe } } as any), other, jest.fn());
            expect(other.locals.requestId).toMatch(/^[0-9a-f-]{36}$/);
        }
        const fromList: any = fakeResponse();
        RequestIdMiddleware(fakeRequest({ headers: { 'x-request-id': ['list-123456', 'x'] } } as any), fromList, jest.fn());
        expect(fromList.locals.requestId).toBe('list-123456');
    });
});

describe('requireFeature', () => {
    it('reads the flag on every request: next() when on, 404 with the message when off', () => {
        let on = true;
        const middleware = requireFeature(() => on, 'AI_DISABLED');
        const next = jest.fn();
        middleware(fakeRequest(), fakeResponse(), next);
        expect(next).toHaveBeenCalledTimes(1);
        on = false;
        const res = fakeResponse();
        middleware(fakeRequest(), res, next);
        expect(next).toHaveBeenCalledTimes(1);
        expect(res.statusCode).toBe(404);
        expect(res.body.info).toMatch(/MODULES\.ai/);
    });
});

describe('PrivacyRegistry', () => {
    it('keeps the handlers in order, replaces one with the same name and checks them', () => {
        const registry = new PrivacyRegistry();
        registry.register({ name: 'a', export: async () => 1 });
        registry.register({ name: 'b', erase: async () => undefined });
        registry.register({ name: 'a', export: async () => 2 });
        expect(registry.list().map(handler => handler.name)).toEqual(['a', 'b']);
        expect(() => registry.register({ name: '' } as any)).toThrow(/needs a name/);
        expect(() => registry.register({ name: 'c' })).toThrow(/needs export\(\), erase\(\) or both/);
        registry.clear();
        expect(registry.list()).toEqual([]);
        registerPrivacyHandler({ name: 'unit-test', export: async () => null });
        expect(privacyRegistry.list().some(handler => handler.name === 'unit-test')).toBe(true);
    });
});

describe('the audit row and its subscribers', () => {
    it('masks, cuts every text to its column and takes the actor of the event when the context has none', () => {
        const row = auditRowOf({
            action: 'x'.repeat(80), entity: 'User', entityId: 42, changes: { password: 'p', name: 'Ana' },
            context: { actorId: null, actorRole: null, ipAddress: '2001:db8::1'.repeat(6), requestId: 'r'.repeat(80) }, actorId: 'u-1',
        });
        expect(row.action).toHaveLength(60);
        expect(row.actor_id).toBe('u-1');
        expect(row.entity_id).toBe('42');
        expect(row.ip_address).toHaveLength(45);
        expect(row.request_id).toHaveLength(64);
        expect(JSON.parse(String(row.changes))).toEqual({ password: '***', name: 'Ana' });
        expect(auditRowOf({ action: '', context: null as any }).action).toBe('unknown');
    });

    it('subscribes once per audited event (a second call replaces, never duplicates)', () => {
        const bus = new EventBus<any>(() => undefined);
        registerAuditSubscribers(bus);
        registerAuditSubscribers(bus);
        for (const name of auditedEvents()) {
            expect(bus.listenerCount(name)).toBe(1);
        }
        expect(auditedEvents()).toEqual(expect.arrayContaining(['entity.created', 'user.logged_in', 'user.login_failed', 'user.role_changed', 'oauth.linked', 'user.two_factor_enabled']));
    });
});

describe('ConfigReactions: a configuration change empties the caches, keeping what was set on purpose', () => {
    it('clears the AI and OAuth adapters, rebuilds the email transporter and the file storage', async () => {
        const bus = new EventBus<any>(() => undefined);
        registerConfigReactions(bus);
        const ai = jest.spyOn(AIProviderFactory, 'clearCache');
        const oauth = jest.spyOn(OAuthProviderFactory, 'clearCache');

        const before = getFileStorage();
        EmailService.resetInstance();
        const service = EmailService.getInstance();
        const transporter = (service as any).transporter;
        await bus.publish('config.changed', { file: 'tenshi-config.json', changed: ['EMAIL.PROVIDER'], needRestart: [] });
        expect(ai).toHaveBeenCalled();
        expect(oauth).toHaveBeenCalled();
        expect((service as any).transporter).not.toBe(transporter);
        expect(getFileStorage()).not.toBe(before);

        // A transporter or a storage set by the application is kept
        const custom: any = { name: 'custom', sendMail: async () => true };
        EmailService.useTransporter(custom);
        const storage: any = { provider: 'local' };
        setFileStorage(storage);
        await bus.publish('config.changed', { file: 'tenshi-config.json', changed: ['EMAIL.HOST'], needRestart: [] });
        expect((EmailService.getInstance() as any).transporter).toBe(custom);
        expect(getFileStorage()).toBe(storage);
        refreshFileStorageFromConfig();
        expect(getFileStorage()).toBe(storage);

        setFileStorage(null);
        EmailService.resetInstance();
        EmailService.refreshFromConfig();
        jest.restoreAllMocks();
    });
});

describe('sample module helpers', () => {
    it('GET /audit filters: exact values, ISO dates, newest first; an invalid date is refused', () => {
        const options: any = auditFilters(fakeRequest({ query: { actor_id: ' u-1 ', action: 'entity.created', from: '2026-01-01', to: '2026-02-01', other: 'x' } } as any));
        expect(options.where.actor_id).toBe('u-1');
        expect(options.where.action).toBe('entity.created');
        expect(options.where.created_date).toBeDefined();
        expect(options.where.other).toBeUndefined();
        expect(options.order).toEqual({ created_date: 'DESC', id: 'DESC' });
        expect((auditFilters(fakeRequest({ query: { from: '2026-01-01' } } as any)) as any).where.created_date).toBeDefined();
        expect((auditFilters(fakeRequest({ query: { to: '2026-01-01' } } as any)) as any).where.created_date).toBeDefined();
        expect(auditFilters(fakeRequest({ query: { to: 'tomorrow' } } as any))).toBeNull();
        expect(auditFilters(fakeRequest({ query: {} } as any))).toEqual({ where: {}, order: { created_date: 'DESC', id: 'DESC' } });
    });

    it('GET /audit: a day without an hour is the whole day, a topic groups actions and a person is looked for by name or email', () => {
        const of = (query: Record<string, string>) => (auditFilters(fakeRequest({ query } as any)) as any);
        const until = of({ to: '2026-02-01' }).where.created_date.value as Date;
        expect(until.getTime() - new Date('2026-02-01T00:00:00.000Z').getTime()).toBe(24 * 3600 * 1000 - 1);
        const exact = of({ to: '2026-02-01T10:00:00.000Z' }).where.created_date.value as Date;
        expect(exact.toISOString()).toBe('2026-02-01T10:00:00.000Z');
        const starts = Object.values(of({ topic: 'access' }).where.action.objectLiteralParameters);
        expect(starts).toContain('user.logged\\_in%'); // "_" is any character in a LIKE, so it goes escaped
        expect(starts.some(start => String(start).startsWith('role.'))).toBe(false);
        expect(auditFilters(fakeRequest({ query: { topic: 'nope' } } as any))).toBeNull();
        // Whoever did it OR whoever it was done to: two alternatives, each one with the rest of the filters
        const person = of({ person: 'ana', topic: 'roles', security: 'true' }).where;
        expect(Array.isArray(person)).toBe(true);
        expect(person).toHaveLength(2);
        expect(person.every((one: any) => one.is_security !== undefined && one.action !== undefined)).toBe(true);
    });

    it('the device of a session is told in words, and an IPv4 written inside an IPv6 is shown plain', () => {
        const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
        const safari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
        expect(deviceWords(chrome)).toBe('Chrome · Windows');
        expect(deviceWords(chrome.replace('Safari/537.36', 'Safari/537.36 Edg/143.0.0.0'))).toBe('Edge · Windows');
        expect(deviceWords(safari)).toBe('Safari · iPhone');
        expect(deviceWords('node')).toBeNull();
        expect(deviceWords(null)).toBeNull();
        expect(plainIp('::ffff:203.0.113.9')).toBe('203.0.113.9');
        expect(plainIp('2001:db8::1')).toBe('2001:db8::1');
    });

    it('the alert of a new device compares the browser family and the system, never their versions', () => {
        const chrome143 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
        const chrome144 = chrome143.replace('Chrome/143.0.0.0', 'Chrome/144.0.7000.12');
        const onMac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
        const firefox = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:135.0) Gecko/20100101 Firefox/135.0';
        // A browser that updated itself is the same device
        expect(deviceKeyOf(chrome144)).toBe(deviceKeyOf(chrome143));
        // Another system or another browser is a new one
        expect(deviceKeyOf(onMac)).not.toBe(deviceKeyOf(chrome143));
        expect(deviceKeyOf(firefox)).not.toBe(deviceKeyOf(chrome143));
        // A client no rule names is compared whole
        expect(deviceKeyOf('Agent-A')).toBe(deviceKeyOf('Agent-A'));
        expect(deviceKeyOf('Agent-A')).not.toBe(deviceKeyOf('Agent-B'));
    });

    it('AuditLogDTO parses the changes and survives a text that is not JSON', () => {
        const dto = new AuditLogDTO(fakeRequest());
        expect(dto.entityToResponse({ id: 1, changes: '{"a":1}' } as any).changes).toEqual({ a: 1 });
        expect(dto.entityToResponse({ id: 2, changes: 'plain' } as any).changes).toBe('plain');
        expect(dto.entitiesToResponse(null)).toEqual([]);
        expect(dto.entityFromPostBody()).toEqual({});
        expect(dto.entityFromPutBody()).toEqual({});
    });

    it('UserNotificationDTO answers only the ids of the users, never their rows', () => {
        const dto = new UserNotificationDTO(fakeRequest({ body: { user_receive_id: 'u-2', notification_code: 'WELCOME', user_send_id: 'u-1' } } as any));
        expect(dto.entityFromPostBody()).toEqual(expect.objectContaining({ user_receive: { id: 'u-2' }, notification: { code: 'WELCOME' }, user_send: { id: 'u-1' } }));
        const response = dto.entityToResponse({ id: 1, user_receive: { id: 'u-2', password: 'hash' }, user_send: null, notification: { code: 'W' } } as any);
        expect(response).toEqual(expect.objectContaining({ user_receive: 'u-2', user_send: null, notification: 'W' }));
        expect(JSON.stringify(response)).not.toContain('hash');
        expect(dto.entityToResponseCompleteInformation({ id: 1, user_receive: 'u-2', notification: 'W' } as any, null))
            .toEqual(expect.objectContaining({ user_receive: 'u-2', code: 'W', type: null }));
    });

    it('NotificationDTO: an edit only changes the fields sent; a creation fills the NOT NULL texts', () => {
        const edit = new NotificationDTO(fakeRequest({ body: { subject: 'Nuevo' } } as any)).entityFromPutBody();
        expect(edit.subject).toBe('Nuevo');
        expect(edit.required_send_email).toBeUndefined();
        expect(edit.another_message).toBeUndefined();
        const create = new NotificationDTO(fakeRequest({ body: { code: 'C', subject: 'S', email_message: 'M' } } as any)).entityFromPostBody();
        expect(create).toEqual(expect.objectContaining({ another_message: '', notification_message: '', required_send_email: false, is_deleted: false }));
    });

    it('consents: only the types of PRIVACY.CONSENT_TYPES and a version', () => {
        expect(isKnownConsentType('terms')).toBe(true);
        expect(isKnownConsentType('anything')).toBe(false);
        expect(parseConsent({ type: 'privacy', version: 3 })).toEqual({ type: 'privacy', version: '3' });
        expect(parseConsent({ type: 'privacy', version: '' })).toBeNull();
        expect(parseConsent({ type: 'privacy', version: 'v'.repeat(51) })).toBeNull();
        expect(parseConsent(null)).toBeNull();
        expect(parseConsentList(undefined)).toEqual([]);
        expect(parseConsentList('terms')).toBeNull();
        expect(parseConsentList([{ type: 'terms', version: '1' }, { type: 'x', version: '1' }])).toBeNull();
        expect(parseConsentList(Array.from({ length: 21 }, () => ({ type: 'terms', version: '1' })))).toBeNull();
    });
});
