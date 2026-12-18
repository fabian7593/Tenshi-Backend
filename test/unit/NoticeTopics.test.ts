import { SUPPORTED_LANGUAGES, Language } from '@TenshiJS/i18n/Languages';
import { channelAllowed } from '@TenshiJS/preferences/PreferenceRegistry';
import { MESSAGES_TOPIC, declareNoticeTopic, noticeTopics, topicOf, topicText } from '@TenshiJS/preferences/NoticeTopics';
import { noticePreviews } from '@TenshiJS/builtin/notification/utils/NoticePreviews';
import { SCHEDULE_NOTICES } from '@TenshiJS/builtin/schedules/services/ScheduleNotices';

/* 3.2.1: the notices a person chooses to receive, by topic. */

const LINKS = { billing: '', plans: '', companies: '', brand: '', reviewPayment: '', credits: '', conversation: '' };

describe('the topics of the notices (NoticeTopics.ts)', () => {
    it('every notice of Tenshi is in a topic: a new one without it would hide among the messages', () => {
        const codes = [...new Set([...noticePreviews(LINKS as never).map(preview => preview.notice.code), ...Object.values(SCHEDULE_NOTICES)])];
        expect(codes.length).toBeGreaterThan(30);
        expect(codes.filter(code => topicOf(code).key === MESSAGES_TOPIC)).toEqual([]);
    });

    it('no code is in two topics, and what is fixed is a channel the topic uses', () => {
        const all = noticeTopics().flatMap(topic => topic.codes);
        expect(new Set(all).size).toBe(all.length);
        for (const topic of noticeTopics()) expect(topic.channels).toEqual(expect.arrayContaining([...topic.fixed]));
    });

    it('every topic has its name and its description in the five languages', () => {
        for (const language of SUPPORTED_LANGUAGES as readonly Language[]) {
            for (const topic of noticeTopics()) {
                const text = topicText(topic, language);
                expect([topic.key, language, text.name !== '', text.description !== '']).toEqual([topic.key, language, true, true]);
            }
        }
    });

    it('the code wins over its topic, the topic over "*", and a fixed channel is never off', () => {
        expect(channelAllowed({ 'topic.schedules': ['in_app'] }, 'SCHEDULE_DONE', 'email')).toBe(false);
        expect(channelAllowed({ 'topic.schedules': ['in_app'], SCHEDULE_DONE: ['email'] }, 'SCHEDULE_DONE', 'email')).toBe(true);
        expect(channelAllowed({ 'topic.schedules': ['email'], '*': [] }, 'SCHEDULE_DONE', 'email')).toBe(true);
        expect(channelAllowed({ '*': [], 'topic.payments': [], SUBSCRIPTION_PAYMENT_FAILED: [] }, 'SUBSCRIPTION_PAYMENT_FAILED', 'in_app')).toBe(true);
        expect(channelAllowed({ '*': [] }, 'SUBSCRIPTION_PAYMENT_FAILED', 'email')).toBe(false);
        expect(channelAllowed({ 'topic.messages': [] }, 'WELCOME', 'in_app')).toBe(false);
    });

    it('a project adds its own topic, with its own words (English when the language has none)', () => {
        declareNoticeTopic({ key: 'orders', codes: ['ORDER_SHIPPED'], channels: ['email', 'in_app'], fixed: [], audience: 'everyone',
                             texts: { en: { name: 'Orders', description: 'When an order ships.' } } });
        expect(topicOf('ORDER_SHIPPED').key).toBe('orders');
        expect(topicText(topicOf('ORDER_SHIPPED'), 'ja').name).toBe('Orders');
        expect(noticeTopics().map(topic => topic.key).slice(-2)).toEqual(['orders', MESSAGES_TOPIC]);
        expect(() => declareNoticeTopic({ key: 'No Good', codes: [], channels: [], fixed: [], audience: 'everyone' })).toThrow('lower case');
    });
});
