import { normalizeNotificationsConfig, notificationTypesProblems, DEFAULT_NOTIFICATION_TYPES } from '@TenshiJS/config/ConfigManager';
import { apiDocsOf, fieldsOf, resourceNames } from '@TenshiJS/openapi/EntitySchema';
import { UnitDynamicCentral } from '@TenshiJS/entity/UnitDynamicCentral';
import { availableHtmlTemplates } from '@TenshiJS/utils/htmlTemplateUtils';
import { Notification } from '@TenshiJS/entity/Notification';
import { UserNotification } from '@TenshiJS/entity/UserNotification';
import ConfigManager from '@TenshiJS/config/ConfigManager';

/*
    2.1g: NOTIFICATIONS.TYPES (normalize and `config check`), the docs of the fields of an entity for the contract
    (static apiDocs) and the list of the HTML templates of the project.
*/
describe('NOTIFICATIONS configuration', () => {
    it('the defaults are GENERAL, SYSTEM, SECURITY and BILLING (no APPOINTMENT)', () => {
        expect(normalizeNotificationsConfig(undefined).TYPES).toEqual(['GENERAL', 'SYSTEM', 'SECURITY', 'BILLING']);
        expect(DEFAULT_NOTIFICATION_TYPES).not.toContain('APPOINTMENT');
        expect(normalizeNotificationsConfig(undefined).TEST_RATE_LIMIT).toEqual({ ENABLED: true, MAX_REQUESTS: 5, WINDOW_SECONDS: 60 });
    });

    it('keeps a valid list without repeated names and reads the limit', () => {
        const config = normalizeNotificationsConfig({ TYPES: ['GENERAL', 'APPOINTMENT_CREDIT', 'GENERAL'], TEST_RATE_LIMIT: { ENABLED: false, MAX_REQUESTS: 2, WINDOW_SECONDS: 10 } });
        expect(config.TYPES).toEqual(['GENERAL', 'APPOINTMENT_CREDIT']);
        expect(config.TEST_RATE_LIMIT).toEqual({ ENABLED: false, MAX_REQUESTS: 2, WINDOW_SECONDS: 10 });
    });

    it.each([[[]], [['general']], [['A B']], [['X'.repeat(41)]], [[1]], ['GENERAL']])('a bad list (%j) falls back to the defaults', (types) => {
        expect(normalizeNotificationsConfig({ TYPES: types }).TYPES).toEqual(['GENERAL', 'SYSTEM', 'SECURITY', 'BILLING']);
    });

    it('config check: no problem without the section or with a good list; a problem for an empty list or a bad name', () => {
        expect(notificationTypesProblems(undefined)).toEqual([]);
        expect(notificationTypesProblems({})).toEqual([]);
        expect(notificationTypesProblems({ TYPES: ['GENERAL', 'ORDER_PAID'] })).toEqual([]);
        expect(notificationTypesProblems({ TYPES: [] })[0]).toMatch(/at least one/);
        expect(notificationTypesProblems({ TYPES: 'GENERAL' })[0]).toMatch(/at least one/);
        expect(notificationTypesProblems({ TYPES: ['General'] })[0]).toMatch(/UPPER_CASE/);
        expect(notificationTypesProblems({ TYPES: [5] })[0]).toMatch(/UPPER_CASE/);
    });
});

describe('static apiDocs of the entities', () => {
    it('Notification documents every field; the type enum is the one of the configuration; code is not in the edit body', () => {
        const fields = fieldsOf(Notification);
        const types = ConfigManager.getInstance().getConfig().NOTIFICATIONS.TYPES;
        expect(fields.get('type')!.schema).toEqual(expect.objectContaining({ enum: types, example: 'SECURITY' }));
        expect(fields.get('code')!.schema.description).toMatch(/cannot change/);
        expect(fields.get('is_system')!.schema.readOnly).toBe(true);
        expect(apiDocsOf(Notification)!.editExcludes).toEqual(['code']);
        for (const [name, field] of fields) {
            if (name === 'is_deleted' || name === 'updated_date') continue;
            expect(field.schema.description).toBeTruthy();
        }
    });

    it('a boolean column that may be null is a boolean or null', () => {
        expect(fieldsOf(Notification).get('customized')!.schema.type).toEqual(['boolean', 'null']);
    });

    it('a resource is called what its entity says, else its class in words, with its plural', () => {
        expect(resourceNames(Notification)).toEqual({ one: 'Notification', many: 'Notifications' });
        expect(resourceNames(UnitDynamicCentral)).toEqual({ one: 'Value of a list', many: 'Values of the lists' });
        expect(resourceNames(class AiCreditRate {})).toEqual({ one: 'AI credit rate', many: 'AI credit rates' });
        expect(resourceNames(class ProductCategory {})).toEqual({ one: 'Product category', many: 'Product categories' });
        expect(resourceNames(class GiftBox {})).toEqual({ one: 'Gift box', many: 'Gift boxes' });
    });

    it('UserNotification has examples and a plain class has no docs', () => {
        expect(fieldsOf(UserNotification).get('is_read')!.schema.example).toBe(false);
        expect(fieldsOf(UserNotification).get('user_send')).toBeUndefined();
        expect(apiDocsOf(class Plain {})).toBeNull();
    });
});

describe('availableHtmlTemplates', () => {
    it('lists the HTML files of the templates folder by name, sorted', () => {
        const names = availableHtmlTemplates();
        expect(names).toEqual([...names].sort());
        expect(names).toContain('activeAccountPage');
        expect(names.every(name => !name.endsWith('.html'))).toBe(true);
    });
});
