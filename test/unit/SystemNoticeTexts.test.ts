import { Notification } from '@TenshiJS/entity/Notification';
import { SUPPORTED_LANGUAGES } from '@TenshiJS/i18n/Languages';
import { SystemNotice, inEveryLanguage, noticeTextOf, noticeVariables } from '@TenshiJS/builtin/notification/utils/SystemNotice';
import { noticePreviews } from '@TenshiJS/builtin/notification/utils/NoticePreviews';
import {
    declareSystemNotice, isDeclaredNotice, noticeEdit, originalNoticeText, originalVersion, sampleNotice, unknownVariable, variablesOfNotice,
} from '@TenshiJS/builtin/notification/utils/NoticeTexts';
import { endedNotice } from '@TenshiJS/builtin/notification/subscribers/SubscriptionNotices';

/*
    2.1r.2: the owner of the SaaS writes the text of a system notice. What the editor shows is what goes out today, the variables always
    have a value, a wrong one is refused, and what would do nothing is never accepted.
*/
describe('system notices: the variables', () => {
    const codes = [...new Set(noticePreviews().map(preview => preview.notice.code))];

    it('every case of a notice has the same variables, with a value, in every language', () => {
        for (const code of codes) {
            const notices = noticePreviews().filter(preview => preview.notice.code === code).map(preview => preview.notice);
            const names = Object.keys(noticeVariables(notices[0].texts.en)).sort();
            for (const notice of notices) {
                for (const language of SUPPORTED_LANGUAGES) {
                    const variables = noticeVariables(notice.texts[language]);
                    expect({ code, language, names: Object.keys(variables).sort() }).toEqual({ code, language, names });
                    expect(Object.values(variables).filter(value => value.trim() === '' || /[{}]/.test(value))).toEqual([]);
                }
            }
        }
    });

    it('the text the editor starts from, filled, is exactly what Tenshi sends in every case and language', () => {
        for (const { id, notice } of noticePreviews()) {
            for (const language of SUPPORTED_LANGUAGES) {
                const text = notice.texts[language];
                const sent = noticeTextOf(text, originalNoticeText(notice.code, language));
                expect({ id, language, subject: sent.subject, message: sent.message, short: sent.short ?? sent.subject })
                    .toEqual({ id, language, subject: text.subject, message: text.message, short: text.short ?? text.subject });
            }
        }
    });

    it('says the variables of a notice with an example a person can read', () => {
        const variables = variablesOfNotice('SUBSCRIPTION_RESUMED', 'es');
        expect(variables.map(variable => variable.name)).toEqual(['plan', 'date', 'title', 'details', 'short']);
        expect(variables[0].example).toBe('Pro');
        expect(variables[1].example).toContain('febrero');
        expect(variablesOfNotice('SOMETHING_ELSE', 'es')).toEqual([]);
        // It says one thing more when the next period is paid by hand: its editor starts from what Tenshi says in each case
        expect(originalNoticeText('SUBSCRIPTION_RESUMED', 'es').email_message).toBe('{details}');
    });
});

describe('system notices: the text that goes out', () => {
    it('is the one of Tenshi without a version of the owner, and the one of the owner with the same data', () => {
        const names = inEveryLanguage(language => language === 'ja' ? 'プロ' : 'Pro');
        const text = endedNotice(names, 'Free', 1, '').texts.ja;
        expect(text.message).toContain('プロ');
        expect(noticeTextOf(text, undefined)).toBe(text);
        const own = noticeTextOf(text, { subject: '{plan} 終了', email_message: 'お知らせ: {details}', notification_message: '' });
        expect(own).toEqual({ subject: 'プロ 終了', message: `お知らせ: ${text.message}` });
    });
});

describe('system notices: what an edit may change', () => {
    const stored = (over: Partial<Notification> = {}): Notification => Object.assign(originalVersion('SUBSCRIPTION_RESUMED', 'en'), over);

    it('marks the version as the one of the owner only when a text says something else', () => {
        const current = stored();
        const sameForm = { subject: current.subject, email_message: current.email_message, notification_message: current.notification_message, action_text: null, action_url: '', required_send_email: 1,
                           text_from_email_message_json: false, language: 'en', type: 'BILLING' };
        expect(noticeEdit(current, sameForm)).toEqual({ change: {}, errors: [] });
        expect(noticeEdit(current, { subject: '  Good news: {plan} goes on ' })).toEqual({
            change: { subject: 'Good news: {plan} goes on', email_message: current.email_message, notification_message: current.notification_message, customized: true }, errors: [],
        });
    });

    it('refuses a variable the notice does not have, with the valid ones, and a loose brace', () => {
        const { change, errors } = noticeEdit(stored(), { subject: 'Hello {name}', email_message: 'Your {plan is back' });
        expect(change).toEqual({});
        expect(errors).toEqual([
            { field: 'subject', code: 'invalid', params: { reason: 'unknown_variable', variable: '{name}', allowed: 'plan, date, title, details, short' } },
            { field: 'email_message', code: 'invalid', params: { reason: 'unknown_variable', variable: '{', allowed: 'plan, date, title, details, short' } },
        ]);
        expect(unknownVariable('{plan} and {date}', ['plan', 'date'])).toBeNull();
        expect(unknownVariable('50 %}', ['plan'])).toBe('}');
    });

    it('refuses an empty text, a long one and a field the code decides', () => {
        const { errors } = noticeEdit(stored(), { subject: ' ', email_message: 'x'.repeat(801), type: 'SECURITY', action_url: 'https://example.com', language: 'es' });
        expect(errors).toEqual([
            { field: 'type', code: 'invalid', params: { reason: 'not_editable' } },
            { field: 'action_url', code: 'invalid', params: { reason: 'not_editable' } },
            { field: 'language', code: 'invalid', params: { reason: 'not_editable' } },
            { field: 'subject', code: 'required' },
            { field: 'email_message', code: 'too_long', params: { max: 800 } },
        ]);
    });
});

describe('system notices of a project', () => {
    it('can be edited only when the module declares them', () => {
        const sample: SystemNotice = {
            code: 'ORDER_SHIPPED', type: 'GENERAL',
            texts: inEveryLanguage(() => ({ subject: 'Order 12 is on its way', message: 'It arrives on Monday.', variables: { order: '12', day: 'Monday' } })),
        };
        expect(isDeclaredNotice('ORDER_SHIPPED')).toBe(false);
        expect(sampleNotice('ORDER_SHIPPED')).toBeNull();
        declareSystemNotice('ORDER_SHIPPED', () => sample);
        expect(isDeclaredNotice('ORDER_SHIPPED')).toBe(true);
        expect(variablesOfNotice('ORDER_SHIPPED', 'pt-BR').map(variable => variable.name)).toEqual(['order', 'day', 'title', 'details', 'short']);
        expect(originalNoticeText('ORDER_SHIPPED', 'pt-BR')).toEqual({ subject: '{title}', email_message: '{details}', notification_message: '{short}' });
    });
});
