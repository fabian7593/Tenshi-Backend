import { DEFAULT_FEEDBACK_REASONS, normalizeAIConfig } from '@TenshiJS/config/ConfigManager';
import { readFeedbackInput, readFeedbackListQuery, readFeedbackSummaryQuery } from '@TenshiJS/builtin/ai/dtos/AIRequestDTO';
import { feedbackTotalsToResponse } from '@TenshiJS/builtin/ai/dtos/AIResponseDTO';

/*
    3.1.10, useful / not useful: the reasons of the configuration, what a vote may say, the queries of the counts
    and the share of useful answers.
*/
describe('3.1.10: useful / not useful', () => {
    it('AI.FEEDBACK keeps the valid reason keys, else the default list', () => {
        expect(normalizeAIConfig({}).FEEDBACK).toEqual({ REASONS: [...DEFAULT_FEEDBACK_REASONS], MAX_COMMENT_CHARS: 1000 });
        expect(normalizeAIConfig({ FEEDBACK: { REASONS: ['Wrong_Price', 'old policy', 'wrong_price', '9lives', 'other'], MAX_COMMENT_CHARS: 300 } }).FEEDBACK)
            .toEqual({ REASONS: ['wrong_price', 'other'], MAX_COMMENT_CHARS: 300 });
        expect(normalizeAIConfig({ FEEDBACK: { REASONS: ['no way!'] } }).FEEDBACK.REASONS).toEqual([...DEFAULT_FEEDBACK_REASONS]);
        expect(normalizeAIConfig({ FEEDBACK: { REASONS: 'incorrect, other' } }).FEEDBACK.REASONS).toEqual(['incorrect', 'other']);
    });

    it('a vote says useful; a reason of the list only when it was not; a comment within the limit', () => {
        const ai = normalizeAIConfig({ FEEDBACK: { MAX_COMMENT_CHARS: 20 } });
        expect(readFeedbackInput({ useful: true }, ai)).toEqual({ useful: true, reason: null, comment: null });
        expect(readFeedbackInput({ useful: false, reason: 'incomplete', comment: '  Missing a part. ' }, ai))
            .toEqual({ useful: false, reason: 'incomplete', comment: 'Missing a part.' });
        expect(readFeedbackInput({ useful: false, reason: '', comment: null }, ai)).toEqual({ useful: false, reason: null, comment: null });
        const refused = (body: unknown) => { try { readFeedbackInput(body, ai); return null; } catch (error: any) { return error.fieldErrors?.[0]?.field; } };
        expect([refused({}), refused({ useful: 'yes' }), refused({ useful: true, reason: 'incomplete' }), refused({ useful: false, reason: 'boring' }),
                refused({ useful: false, comment: 'x'.repeat(21) }), refused({ useful: false, comment: 7 })])
            .toEqual(['useful', 'useful', 'reason', 'reason', 'comment', 'comment']);
    });

    it('the queries of the counts and of the list', () => {
        const today = new Date(2026, 11, 13);
        expect(readFeedbackSummaryQuery({}, today)).toEqual({ scope: 'mine', group: 'day', from: '2026-12-01', to: '2026-12-13', userId: null, promptKey: null });
        expect(readFeedbackSummaryQuery({ scope: 'platform', group_by: 'prompt', prompt_key: ' ai.chat ' }, today))
            .toEqual(expect.objectContaining({ scope: 'platform', group: 'prompt', promptKey: 'ai.chat' }));
        expect(() => readFeedbackSummaryQuery({ group_by: 'purpose' }, today)).toThrow('group_by');
        expect(readFeedbackListQuery({ useful: 'false', reason: 'incorrect' }, today))
            .toEqual({ from: '2026-12-01', to: '2026-12-13', useful: false, reason: 'incorrect', promptKey: null });
        expect(readFeedbackListQuery({}, today).useful).toBeNull();
        expect(() => readFeedbackListQuery({ useful: 'maybe' }, today)).toThrow('useful');
    });

    it('the share of useful answers has one decimal, and none without votes', () => {
        expect(feedbackTotalsToResponse({ total: 3, useful: 2, notUseful: 1 })).toEqual({ total: 3, useful: 2, not_useful: 1, useful_percent: 66.7 });
        expect(feedbackTotalsToResponse({ total: 0, useful: 0, notUseful: 0 }).useful_percent).toBeNull();
    });
});
