import { config } from '@TenshiJS/index';
import { normalizeAIConfig, normalizeConfig } from '@TenshiJS/config/ConfigManager';
import { aiSwitchAdvice } from '@TenshiJS/config/ConfigCheck';
import { isAIPieceByPlan, isAIPieceOn, pieceState, planFeatureOf } from '@TenshiJS/ai/AIFeatures';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';

/*
    3.1.14, the switches of the AI: each piece on or off (AI.FEATURES), the pieces a plan must include
    (AI.PLAN_FEATURES) and what a free plan may do with a model that costs money (AI.FREE_PLAN_PAID_MODELS).
*/

const savedAI = config.AI;

afterEach(() => {
    config.AI = savedAI;
    jest.restoreAllMocks();
});

describe('The switches of the AI as the configuration reads them', () => {
    it('every piece is on unless it says false; only the known plan pieces; "packs" by default', () => {
        const empty = normalizeAIConfig({});
        expect(empty.FEATURES).toEqual({ CHAT: true, ATTACHMENTS: true, AGENTS: true, COMPLETE: true, SEARCH: true, SHARE: true, FEEDBACK: true, INSTRUCTIONS: true, WEB: true, APP: true, TASKS: true, REPORTS: true });
        expect(empty.PLAN_FEATURES).toEqual([]);
        expect(empty.FREE_PLAN_PAID_MODELS).toBe('packs');

        const written = normalizeAIConfig({
            FEATURES: { AGENTS: false, SHARE: 'no' },
            PLAN_FEATURES: ['Share', 'agents', 'chat', 'voice', 'agents'],
            FREE_PLAN_PAID_MODELS: 'never',
        });
        expect(written.FEATURES.AGENTS).toBe(false);
        expect(written.FEATURES.SHARE).toBe(true);
        expect(written.PLAN_FEATURES).toEqual(['agents', 'share']);
        expect(written.FREE_PLAN_PAID_MODELS).toBe('never');
        expect(normalizeAIConfig({ FREE_PLAN_PAID_MODELS: 'always' }).FREE_PLAN_PAID_MODELS).toBe('packs');
    });

    it('the pieces of the chat are off with it; the others are not', () => {
        config.AI = normalizeAIConfig({ FEATURES: { CHAT: false } });
        expect(isAIPieceOn('chat')).toBe(false);
        expect(isAIPieceOn('attachments')).toBe(false);
        expect(isAIPieceOn('share')).toBe(false);
        expect(isAIPieceOn('feedback')).toBe(false);
        expect(isAIPieceOn('agents')).toBe(true);
        expect(isAIPieceOn('complete')).toBe(true);
        expect(isAIPieceOn('search')).toBe(true);
    });
});

describe('What the plan of an owner finds of a piece', () => {
    it('off in the configuration, by plan only while billing is on, and the feature ai_<piece> of the plan', () => {
        config.AI = normalizeAIConfig({ FEATURES: { COMPLETE: false }, PLAN_FEATURES: ['agents', 'complete'] });
        const billing = jest.spyOn(moduleRegistry, 'isActive').mockImplementation((name: string) => name === 'billing');
        const withAgents = { features: [planFeatureOf('agents')] };

        expect(pieceState('complete', withAgents)).toBe('off');
        expect(pieceState('agents', withAgents)).toBe('on');
        expect(pieceState('agents', { features: [] })).toBe('not_in_plan');
        expect(pieceState('agents', { features: null })).toBe('on');
        expect(pieceState('share', { features: [] })).toBe('on');
        expect(isAIPieceByPlan('agents')).toBe(true);

        billing.mockImplementation(() => false);
        expect(isAIPieceByPlan('agents')).toBe(false);
        expect(pieceState('agents', { features: [] })).toBe('on');
    });
});

describe('The config check explains the switches', () => {
    it('unknown names, a piece by plan that is off, the pieces of the chat with the chat off', () => {
        const raw = {
            FEATURES: { CHAT: false, SHARE: true, AGENTS: false, VOICE: true, SEARCH: 'yes' },
            PLAN_FEATURES: ['agents', 'chat', 'voice'],
            FREE_PLAN_PAID_MODELS: 'always',
        };
        const checked = normalizeConfig({ AI: raw, MODULES: { ai: true } });
        const advice = aiSwitchAdvice(raw, checked);
        expect(advice).toEqual(expect.arrayContaining([
            expect.stringContaining('AI.FEATURES.VOICE is not a piece of the AI'),
            'AI.FEATURES.SEARCH must be true or false',
            expect.stringContaining('AI.PLAN_FEATURES has "chat", which a plan cannot include'),
            expect.stringContaining('AI.PLAN_FEATURES has "voice", which a plan cannot include'),
            expect.stringContaining('AI.FREE_PLAN_PAID_MODELS must be "packs" or "never"'),
            'AI.PLAN_FEATURES has "agents", which is off (AI.FEATURES): no plan will find it',
            'AI.FEATURES.CHAT is off, so attachments, share, feedback, instructions, web, app, tasks are off too (they live in the chat)',
        ]));
        expect(advice).toHaveLength(7);
        expect(aiSwitchAdvice({}, normalizeConfig({ MODULES: { ai: true } }))).toEqual([]);
        expect(aiSwitchAdvice(raw, normalizeConfig({ AI: raw, MODULES: { ai: false } }))).toEqual([]);
    });
});
