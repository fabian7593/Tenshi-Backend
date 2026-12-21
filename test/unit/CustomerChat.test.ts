import {
    CUSTOMER_CHAT_ROUTES_WITHOUT_API_KEY, CUSTOMER_CHAT_ROUTES_WITHOUT_JWT, normalizeCustomerChatConfig,
} from '@TenshiJS/config/ConfigManager';
import {
    HOSTED_ORIGIN, isPublicKey, isVisitorToken, newPublicKey, newVisitorToken, normalizeOrigin, normalizeOrigins, originAllowed, recentSightings, sightingOriginOf,
    visitorHashOf, withSighting,
} from '@TenshiJS/builtin/customer_chat/utils/CustomerChatOrigins';
import { effectiveLimit, monthStart, nextMonthStart } from '@TenshiJS/builtin/customer_chat/services/CustomerChatAccess';
import { readSettingsInput } from '@TenshiJS/builtin/customer_chat/services/CustomerChatService';
import { forVisitor, saysUnknown } from '@TenshiJS/builtin/customer_chat/services/CustomerChatVisitorService';
import { routeAllowed } from '@TenshiJS/utils/apiKeyUtils';
import { moveCustomerChatSpaces } from '@TenshiJS/builtin/customer_chat/services/CustomerChatTenancy';

/*
    Spec 130 (5.10), the chat for the customers: the pieces that decide alone, without a database. Where it may open (the origins of a
    company), the keys, the settings a company writes, the monthly limit and what a visitor reads.
*/

describe('the chat for the customers: settings', () => {
    it('fills every key, and keeps the limits inside their bounds', () => {
        expect(normalizeCustomerChatConfig(undefined)).toEqual({
            BY_PLAN: true, MAX_MESSAGE_CHARS: 500, MAX_MESSAGES_PER_CONVERSATION: 30, MAX_ORIGINS: 10, KEEP_DAYS: 90,
            RATE_LIMIT: { VISITOR: { ENABLED: true, MAX_REQUESTS: 10, WINDOW_SECONDS: 60 }, ADDRESS: { ENABLED: true, MAX_REQUESTS: 30, WINDOW_SECONDS: 60 } },
        });
        const odd = normalizeCustomerChatConfig({ BY_PLAN: false, MAX_MESSAGE_CHARS: 10, MAX_MESSAGES_PER_CONVERSATION: 1000, MAX_ORIGINS: 99, KEEP_DAYS: 0,
            RATE_LIMIT: { VISITOR: { ENABLED: false } } });
        expect(odd).toEqual(expect.objectContaining({ BY_PLAN: false, MAX_MESSAGE_CHARS: 50, MAX_MESSAGES_PER_CONVERSATION: 200, MAX_ORIGINS: 50, KEEP_DAYS: 0 }));
        expect(odd.RATE_LIMIT.VISITOR.ENABLED).toBe(false);
        expect(normalizeCustomerChatConfig({ MAX_MESSAGE_CHARS: 99999 }).MAX_MESSAGE_CHARS).toBe(4000);
    });

    it('opens only the public door of the visitors, without JWT nor API key', () => {
        expect(CUSTOMER_CHAT_ROUTES_WITHOUT_JWT).toEqual(['/customer-chat/public/*']);
        expect(CUSTOMER_CHAT_ROUTES_WITHOUT_API_KEY).toEqual(CUSTOMER_CHAT_ROUTES_WITHOUT_JWT);
        const routes = [...CUSTOMER_CHAT_ROUTES_WITHOUT_JWT];
        expect(routeAllowed('/customer-chat/public/cc_abc/messages', routes)).toBe(true);
        // The routes of the company stay closed
        for (const path of ['/customer-chat', '/customer-chat/key', '/customer-chat/conversations', '/customer-chat/publicx']) expect(routeAllowed(path, routes)).toBe(false);
    });
});

describe('the chat for the customers: where it may open', () => {
    it('reads a website as its origin: https, lower case, no path', () => {
        expect(normalizeOrigin('https://Www.Example.com/contact?x=1')).toBe('https://www.example.com');
        expect(normalizeOrigin('www.example.com')).toBe('https://www.example.com');
        expect(normalizeOrigin('https://shop.example.com:8443')).toBe('https://shop.example.com:8443');
        expect(normalizeOrigin('http://localhost:3000')).toBe('http://localhost:3000');
        for (const wrong of ['http://www.example.com', 'ftp://example.com', 'https://*.example.com', 'https://intranet', 'https://user:pass@example.com', '', 'javascript:alert(1)', 42, null]) {
            expect([wrong, normalizeOrigin(wrong)]).toEqual([wrong, null]);
        }
        expect(normalizeOrigins(['example.com', 'https://example.com/', 'https://other.example.com'])).toEqual({ origins: ['https://example.com', 'https://other.example.com'], invalid: null });
        expect(normalizeOrigins(['example.com', 'nope']).invalid).toBe('nope');
    });

    it('serves a message only from a listed website, or from its own page when the company keeps it', () => {
        const settings = { origins: ['https://www.example.com'], hosted_page: false };
        expect(originAllowed(settings, 'https://www.example.com')).toBe(true);
        expect(originAllowed(settings, 'https://WWW.example.com')).toBe(true);
        expect(originAllowed(settings, 'https://evil.example.net')).toBe(false);
        expect(originAllowed(settings, 'http://www.example.com')).toBe(false);
        expect(originAllowed(settings, null)).toBe(false);
        expect(originAllowed(settings, HOSTED_ORIGIN)).toBe(false);
        expect(originAllowed({ ...settings, hosted_page: true }, HOSTED_ORIGIN)).toBe(true);
    });

    it('remembers where the line was opened: the listed websites, and only the last ones that are not listed', () => {
        const at = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 12, minutes));
        const listed = ['https://www.example.com'];
        const first = withSighting([], listed[0], listed, at(0))!;
        expect(first).toEqual([{ origin: listed[0], date: at(0).toISOString() }]);
        // Opened again at once: nothing to write
        expect(withSighting(first, listed[0], listed, new Date(at(0).getTime() + 30_000))).toBeNull();
        // Anybody can copy the line: the list of the websites that are not of the company never grows, and never pushes out its own
        let seen = first;
        for (let i = 1; i <= 8; i++) seen = withSighting(seen, `https://copy${i}.example.net`, listed, at(i))!;
        expect(seen.map(one => one.origin)).toEqual(['https://copy8.example.net', 'https://copy7.example.net', 'https://copy6.example.net', listed[0]]);
        // After 30 days it is forgotten
        expect(recentSightings(seen, new Date(Date.UTC(2027, 0, 5)))).toEqual([]);
        // http is remembered as it is, to say that the chat needs https; what is not a website is not remembered
        expect([sightingOriginOf('http://www.Example.com/x'), sightingOriginOf('https://www.example.com'), sightingOriginOf('http://localhost:3000')])
            .toEqual(['http://www.example.com', 'https://www.example.com', 'http://localhost:3000']);
        for (const wrong of ['hosted', 'www.example.com', 'javascript:alert(1)', 'https://intranet', '', null, 7]) expect([wrong, sightingOriginOf(wrong)]).toEqual([wrong, null]);
    });

    it('makes keys and tokens that are random, and keeps only the hash of a token', () => {
        const key = newPublicKey();
        expect(isPublicKey(key)).toBe(true);
        expect(key).not.toBe(newPublicKey());
        expect(isPublicKey('cc_short')).toBe(false);
        expect(isPublicKey("cc_' OR 1=1 --aaaaaaaaaaaaaaa")).toBe(false);
        const token = newVisitorToken();
        expect(isVisitorToken(token)).toBe(true);
        expect(visitorHashOf(token)).toMatch(/^[0-9a-f]{64}$/);
        expect(visitorHashOf(token)).not.toContain(token);
    });
});

describe('the chat for the customers: what a company writes', () => {
    it('takes the defaults and cleans what it can', () => {
        expect(readSettingsInput({})).toEqual({ enabled: false, greeting: null, color: null, sources: 'all', source_ids: [], origins: [], hosted_page: true, monthly_limit: null });
        expect(readSettingsInput({ enabled: true, greeting: '  Hi!  ', color: '#0F766E', sources: 'chosen', source_ids: [3, 3, 5], origins: ['example.com'], hosted_page: false, monthly_limit: 100 }))
            .toEqual({ enabled: true, greeting: 'Hi!', color: '#0f766e', sources: 'chosen', source_ids: [3, 5], origins: ['https://example.com'], hosted_page: false, monthly_limit: 100 });
    });

    it.each([
        [{ enabled: 'yes' }, 'enabled', 'invalid'],
        [{ greeting: 'x'.repeat(301) }, 'greeting', 'too_long'],
        [{ color: 'red' }, 'color', 'format'],
        [{ sources: 'some' }, 'sources', 'invalid'],
        [{ source_ids: ['1'] }, 'source_ids', 'invalid'],
        [{ origins: ['https://intranet'] }, 'origins', 'format'],
        [{ origins: Array.from({ length: 11 }, (_, n) => `https://s${n}.example.com`) }, 'origins', 'out_of_range'],
        [{ monthly_limit: 0 }, 'monthly_limit', 'invalid'],
    ])('refuses %j (%s %s)', (body, field, code) => {
        let caught: any = null;
        try {
            readSettingsInput(body);
        } catch (error) {
            caught = error;
        }
        expect(caught?.status).toBe('VALIDATIONS');
        expect(caught?.fieldErrors?.[0]).toEqual(expect.objectContaining({ field, code }));
    });
});

describe('the chat for the customers: the month and the answer', () => {
    it('counts the month in UTC, with the lower of the two limits', () => {
        const now = new Date('2026-12-20T15:00:00Z');
        expect(monthStart(now).toISOString()).toBe('2026-12-01T00:00:00.000Z');
        expect(nextMonthStart(now).toISOString()).toBe('2027-01-01T00:00:00.000Z');
        expect(effectiveLimit(null, null)).toBeNull();
        expect(effectiveLimit(1000, null)).toBe(1000);
        expect(effectiveLimit(null, 50)).toBe(50);
        expect(effectiveLimit(1000, 5000)).toBe(1000);
    });

    it('shows the visitor the answer without the numbers of the sources', () => {
        expect(forVisitor('Yes, the risotto [1] and the fish [2].')).toBe('Yes, the risotto and the fish.');
        expect(forVisitor('No numbers here')).toBe('No numbers here');
    });

    it('a model that says the sources do not answer is never shown as an answer, even with a citation around it', () => {
        expect(saysUnknown('UNKNOWN')).toBe(true);
        expect(saysUnknown('Lo siento, UNKNOWN [1].')).toBe(true);
        expect(saysUnknown('Yes, we deliver on Sundays [1].')).toBe(false);
        expect(saysUnknown('The status is unknown to me [1].')).toBe(false);
    });
});

describe('the chat for the customers: the move between single and multi-tenant mode', () => {
    /** A database of two tables in memory that answers the statements of moveCustomerChatSpaces. */
    function fakeDatabase(settings: Array<{ id: number; space: string; tenant_id: string | null; user_id: string | null }>,
                          conversations: Array<{ id: number; space: string }>, tableExists = true) {
        const query = async (sql: string, params: unknown[] = []): Promise<any> => {
            if (sql.includes('information_schema')) return [{ n: tableExists ? 1 : 0 }];
            if (sql.startsWith('SELECT id, space')) return settings.map(row => ({ ...row }));
            if (sql.startsWith('UPDATE customer_chat_conversations')) {
                conversations.filter(row => row.space === params[1]).forEach(row => { row.space = String(params[0]); });
                return { affectedRows: 1 };
            }
            if (sql.startsWith('UPDATE customer_chat_settings')) {
                settings.filter(row => row.id === params[1]).forEach(row => { row.space = String(params[0]); });
                return { affectedRows: 1 };
            }
            throw new Error(`unexpected SQL: ${sql}`);
        };
        return { settings, conversations, query };
    }

    it('to multi: each chat and its conversations go to the space of its company, like its sources', async () => {
        const db = fakeDatabase([{ id: 1, space: 'u-1', tenant_id: 'o-1', user_id: 'u-1' }, { id: 2, space: 'u-2', tenant_id: null, user_id: 'u-2' }],
            [{ id: 10, space: 'u-1' }, { id: 11, space: 'u-2' }]);
        expect(await moveCustomerChatSpaces({ to: 'multi', query: db.query })).toBe(1);
        expect(db.settings.map(row => row.space)).toEqual(['org:o-1', 'u-2']);
        expect(db.conversations.map(row => row.space)).toEqual(['org:o-1', 'u-2']);
    });

    it('to single: each chat goes back to the account that set it up', async () => {
        const db = fakeDatabase([{ id: 1, space: 'org:o-1', tenant_id: 'o-1', user_id: 'u-1' }], [{ id: 10, space: 'org:o-1' }]);
        expect(await moveCustomerChatSpaces({ to: 'single', query: db.query })).toBe(1);
        expect(db.settings[0].space).toBe('u-1');
        expect(db.conversations[0].space).toBe('u-1');
    });

    it('a chat whose new space already has one stays where it is, and nothing runs without the tables', async () => {
        const db = fakeDatabase([{ id: 1, space: 'org:o-1', tenant_id: 'o-1', user_id: 'u-1' }, { id: 2, space: 'u-1', tenant_id: 'o-1', user_id: 'u-1' }],
            [{ id: 10, space: 'u-1' }]);
        expect(await moveCustomerChatSpaces({ to: 'multi', query: db.query })).toBe(0);
        expect(db.settings.map(row => row.space)).toEqual(['org:o-1', 'u-1']);
        expect(await moveCustomerChatSpaces({ to: 'multi', query: fakeDatabase([], [], false).query })).toBe(0);
    });
});
