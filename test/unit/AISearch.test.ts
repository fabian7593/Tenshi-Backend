import { excerptOf, fuseMessageRankings, termsPattern } from '@TenshiJS/builtin/ai/services/AISearchService';
import { conversationScopeKey, SEARCHED_KINDS } from '@TenshiJS/ai/search/ConversationIndex';
import { readSearchQuery } from '@TenshiJS/builtin/ai/dtos/AIRequestDTO';

/*
    3.1.13, the search by meaning: the excerpt around what was found, the pattern of the words, the fusion of the two
    rankings of the messages, the scope of the vectors of a person and the query of the route.
*/

const row = (id: number, conversation = 'c1') => ({
    id, conversation_id: conversation, role: 'assistant', content: `message ${id}`, created_date: new Date(), title: 't', user_id: 'u',
    first_name: null, last_name: null, email: null,
});

describe('3.1.13 the search by meaning', () => {
    it('cuts an excerpt around the first word found, with marks where it cut', () => {
        expect(excerptOf('  Short   text  ', ['text'])).toBe('Short text');
        const long = `${'a '.repeat(200)}the delivery costs 2500 ${'b '.repeat(200)}`;
        const excerpt = excerptOf(long, ['delivery'], 60);
        expect(excerpt.startsWith('…')).toBe(true);
        expect(excerpt.endsWith('…')).toBe(true);
        expect(excerpt).toContain('delivery costs 2500');
        expect(excerptOf(long, ['nothing'], 40).startsWith('a a')).toBe(true);
    });

    it('builds one pattern of the words, and none for nothing searchable', () => {
        expect(termsPattern(['delivery', 'envío', '2500'])).toBe('(delivery|envío|2500)');
        expect(termsPattern([])).toBeNull();
        expect(termsPattern(['a.b', 'x|y'])).toBeNull();
    });

    it('fuses the words and the vectors: found by both goes first and says so', () => {
        const fused = fuseMessageRankings([
            [{ row: row(1), score: 1, matchedBy: ['keywords'] }, { row: row(2, 'c2'), score: 0.5, matchedBy: ['keywords'] }],
            [{ row: row(2, 'c2'), score: 0.9, matchedBy: ['vectors'] }, { row: row(3, 'c3'), score: 0.8, matchedBy: ['vectors'] }],
        ], 60);
        expect(fused.map(hit => hit.row.id)).toEqual([2, 1, 3]);
        expect(fused[0].matchedBy).toEqual(['keywords', 'vectors']);
        expect(fused[0].score).toBeCloseTo(1 / 62 + 1 / 61, 10);
    });

    it('keeps the vectors of each person apart and searches only the messages of the history', () => {
        expect(conversationScopeKey('42')).toBe('aiconv:42');
        expect(SEARCHED_KINDS).toEqual(['message', 'stopped', 'run_partial']);
    });

    it('reads the query of GET /ai/search', () => {
        expect(readSearchQuery({ q: '  how much   is shipping ' })).toEqual({ q: 'how much is shipping', limit: 5 });
        expect(readSearchQuery({ q: 'x', limit: '20' })).toEqual({ q: 'x', limit: 20 });
        const fieldOf = (query: any) => { try { readSearchQuery(query); return null; } catch (error: any) { return error.fieldErrors?.[0]; } };
        expect(fieldOf({})).toEqual(expect.objectContaining({ field: 'q', code: 'required' }));
        expect(fieldOf({ q: 'x'.repeat(301) })).toEqual(expect.objectContaining({ field: 'q', code: 'too_long' }));
        expect(fieldOf({ q: 'x', limit: '21' })).toEqual(expect.objectContaining({ field: 'limit', code: 'out_of_range' }));
        expect(fieldOf({ q: ['a', 'b'] })).toEqual(expect.objectContaining({ field: 'q', code: 'invalid' }));
    });
});
