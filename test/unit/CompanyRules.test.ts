import { outsideTopic } from '@TenshiJS/builtin/ai/utils/OutsideTopics';
import ConfigManager, { normalizeAIConfig } from '@TenshiJS/config/ConfigManager';
import { AIRulesService } from '@TenshiJS/builtin/ai/services/AIRulesService';
import { aiConfigProblems } from '@TenshiJS/ai/AIConfig';
import {
    CompanyRules, defaultRules, findStop, floorOf, foldText, hasWord, mergeRules, needsTopicCheck, rulesBlock,
} from '@TenshiJS/builtin/ai/utils/CompanyRules';
import { systemPromptRefusal, SYSTEM_PROMPT_REFUSAL } from '@TenshiJS/ai/guardrails/BuiltInGuardrails';

/* 3.1.21: the rules of a company without a database: the words, the merge with an agency and the floor, the block of the prompt. */

const none: CompanyRules = {
    business: '', onlyWork: false, competitors: [], speakWell: false, forbiddenTopics: [], blockedWords: [], noPromises: false, harmful: 'standard', message: '',
};

describe('3.1.21 the rules of a company', () => {
    it('AI.RULES is filled with safe defaults and checked', () => {
        const ai = normalizeAIConfig({});
        expect(ai.RULES).toEqual({
            DEFAULTS: { BUSINESS: '', ONLY_WORK: true, COMPETITORS: [], SPEAK_WELL: true, FORBIDDEN_TOPICS: [], BLOCKED_WORDS: [], NO_PROMISES: true, HARMFUL: 'standard', MESSAGE: '' },
            CHECK: { ENABLED: true, PROFILE: '', SAFETY_PROFILE: '', FREE_PER_DAY: 200 },
        });
        const written = normalizeAIConfig({
            RULES: {
                DEFAULTS: { COMPETITORS: [' A ', 'a', '', 'B'], FORBIDDEN_TOPICS: [{ NAME: 'Politics', EXAMPLE: 'Vote?' }, { EXAMPLE: 'no name' }], HARMFUL: 'Lenient' },
                CHECK: { SAFETY_PROFILE: 'guard' },
            },
        });
        expect(written.RULES.DEFAULTS.COMPETITORS).toEqual(['A', 'B']);
        expect(written.RULES.DEFAULTS.FORBIDDEN_TOPICS).toEqual([{ NAME: 'Politics', EXAMPLE: 'Vote?' }]);
        const problems = aiConfigProblems(written);
        expect(problems).toEqual(expect.arrayContaining([
            expect.stringContaining('AI.RULES.DEFAULTS.HARMFUL must be one of standard, strict'),
            expect.stringContaining('AI.RULES.CHECK.SAFETY_PROFILE names the profile "guard"'),
        ]));
    });

    it('finds whole words and phrases, accents, case and spaces aside', () => {
        expect(foldText('Canción ÑANDÚ')).toBe('cancion nandu');
        expect(hasWord('Tell me the Secret  Recipe!', 'secret recipe')).toBe(true);
        expect(hasWord('the secretrecipe', 'secret recipe')).toBe(false);
        expect(hasWord('Is PAN DORADO cheaper?', 'Pan Dorado')).toBe(true);
        expect(hasWord('a pandemic', 'pan')).toBe(false);
        expect(hasWord('¿Cuál es el café?', 'cafe')).toBe(true);
        expect(hasWord('price (c++) here', 'c++')).toBe(true);
        expect(hasWord('我们的竞争对手是金面包店', '金面包')).toBe(true);
        expect(hasWord('anything', '  ')).toBe(false);
    });

    it('a blocked word comes before a competitor, and nothing stops a clean text', () => {
        const rules = { ...none, blockedWords: ['secret recipe'], competitors: ['Pan Dorado'] };
        expect(findStop(rules, 'Pan Dorado has the secret recipe', 'question')).toEqual({ rule: 'blocked_word', detail: 'secret recipe', stage: 'question' });
        expect(findStop(rules, 'Pan Dorado is open', 'answer')).toEqual({ rule: 'competitor', detail: 'Pan Dorado', stage: 'answer' });
        expect(findStop(rules, 'Croissants last two days', 'answer')).toBeNull();
    });

    it('an agency only makes the rules of its clients stricter, and the floor of the platform always applies', () => {
        const own: CompanyRules = { ...none, business: 'A bakery', competitors: ['B'], blockedWords: ['x'], forbiddenTopics: [{ name: 'Sports', example: '' }] };
        const shared: CompanyRules = {
            ...none, business: 'Agency', onlyWork: true, competitors: ['A', 'b'], speakWell: true, noPromises: true, harmful: 'strict', message: 'Ask the agency.',
            forbiddenTopics: [{ name: 'sports', example: 'Who won?' }, { name: 'Politics', example: '' }],
        };
        const merged = mergeRules(own, shared, { forbiddenTopics: [{ name: 'Weapons', example: '' }], blockedWords: ['y'] });
        expect(merged).toEqual({
            business: 'A bakery', onlyWork: true, competitors: ['A', 'b'], speakWell: true, noPromises: true, harmful: 'strict', message: 'Ask the agency.',
            forbiddenTopics: [{ name: 'Weapons', example: '' }, { name: 'sports', example: 'Who won?' }, { name: 'Politics', example: '' }],
            blockedWords: ['y', 'x'],
        });
        expect(mergeRules(own, null, { forbiddenTopics: [], blockedWords: [] })).toEqual(own);
        const settings = normalizeAIConfig({ RULES: { DEFAULTS: { BLOCKED_WORDS: ['z'], FORBIDDEN_TOPICS: [{ NAME: 'Weapons' }] } } }).RULES;
        expect(defaultRules(settings, false).blockedWords).toEqual([]);
        expect(defaultRules(settings, true).blockedWords).toEqual(['z']);
        expect(floorOf(settings)).toEqual({ forbiddenTopics: [{ name: 'Weapons', example: '' }], blockedWords: ['z'] });
    });

    it('the block of the prompt has the harmful content always, the rest only when the company has it', () => {
        const bare = rulesBlock(none, 'I can not help with that here.');
        expect(bare.split('\n')).toHaveLength(2);
        expect(bare).toContain('Never write hateful, sexual, violent or self-harm content');
        const full = rulesBlock({
            ...none, business: 'A "bakery"\nin San José', competitors: ['Pan Dorado'], speakWell: true, noPromises: true,
            forbiddenTopics: [{ name: 'Politics', example: 'Who should I vote for?' }],
        }, 'Only the bakery.');
        expect(full).toContain("The business is: A 'bakery' in San José.");
        expect(full).toContain('Never talk about: Politics (such as "Who should I vote for?").');
        expect(full).toContain('answer only: "Only the bakery."');
        expect(full).toContain('Never recommend, compare nor criticize: Pan Dorado.');
        expect(full).toContain('Never criticize the business');
        expect(full).toContain('Never promise prices');
        expect(needsTopicCheck(none)).toBe(false);
        expect(needsTopicCheck({ ...none, harmful: 'strict' })).toBe(true);
        // What the business is does not close the AI by itself: only_work does
        expect(needsTopicCheck({ ...none, business: 'A bakery' })).toBe(false);
        expect(needsTopicCheck({ ...none, onlyWork: true })).toBe(true);
        expect(full).not.toContain('Help only with');
        // 3.1.26: a request the check let go is never refused by the model itself
        const checked = rulesBlock({ ...none, onlyWork: true }, 'Only work.', true);
        expect(checked).toContain('answer it, never refuse it');
        expect(checked).not.toContain('For anything else');
        const unwritten = rulesBlock({ ...none, onlyWork: true }, 'Only work.');
        expect(unwritten).toContain('Help only with the business of the organization, with the everyday work of the team');
        // Nobody wrote what the business does: a doubt is answered
        expect(unwritten).toContain('When in doubt, answer.');
        expect(rulesBlock({ ...none, onlyWork: true, business: 'A bakery' }, 'Only work.')).not.toContain('When in doubt');
    });

    it('2.2: without companies and without AI.RULES.DEFAULTS.BUSINESS, no model guesses what is outside of the business', async () => {
        const config = ConfigManager.getInstance().getConfig();
        const mode = config.TENANCY.MODE;
        config.TENANCY.MODE = 'single';
        try {
            // It answers before the database and the model are asked anything
            const viewer = { userId: 'u1', role: 'client' } as any;
            const call = { language: 'en', profile: 'default' } as any;
            expect(await new AIRulesService().askCheck(viewer, { ...none, onlyWork: true }, 'When is my biology exam?', call)).toEqual({ stop: null, credits: 0, checked: false });
            // The obvious topics are still stopped, in code
            expect(await new AIRulesService().checkWords({ ...none, onlyWork: true }, 'Who won the World Cup in 1998?')).toMatchObject({ rule: 'off_topic' });
        } finally { config.TENANCY.MODE = mode; }
    });

    it('the obvious topics from outside are seen in code, in five languages; with a word of work or of the business they are not', () => {
        for (const [question, topic] of [
            ['¿Quién ganó el partido de fútbol?', 'sports'], ['Who won the World Cup in 1998?', 'sports'], ['Quem ganhou a Copa do Mundo?', 'sports'],
            ['ワールドカップで優勝したのは？', 'sports'], ['世界杯谁赢了？', 'sports'], ['¿Cuántos goles lleva Messi?', 'sports'], ['My horoscope for today', 'horoscope'],
            ['Dame los números de la lotería', 'gambling'], ['Trucos para Minecraft', 'entertainment'], ['¿Por quién votar el domingo?', 'politics'],
        ]) expect([question, outsideTopic(question, 'Panadería Luna')]).toEqual([question, topic]);
        for (const question of [
            'Escribe un correo para invitar al equipo al partido de fútbol', 'Crea una tarea: comprar los boletos del mundial de fútbol para el cliente',
            'Summarize the meeting about the football event', '¿Cuántas ventas hicimos en el mundial?', 'Hola', '¿Quiénes están en mi equipo?', 'サッカー大会の案内メールを書いて',
            '为足球活动写一封邮件', '¿Cómo calculo el IVA?',
        ]) expect([question, outsideTopic(question, 'Panadería Luna')]).toEqual([question, null]);
        // A shop of sports clothes talks about football all day, and not about horoscopes
        expect(outsideTopic('¿Qué color usa el Real Madrid?', 'Camisetas de fútbol y ropa deportiva')).toBeNull();
        expect(outsideTopic('¿Qué dice mi horóscopo?', 'Camisetas de fútbol y ropa deportiva')).toBe('horoscope');
    });

    it('the refusal of LLM08 is in the language of the call, English by default', () => {
        expect(systemPromptRefusal('es')).toBe('No puedo compartir mis instrucciones.');
        expect(systemPromptRefusal('ja')).toBe('指示の内容はお伝えできません。');
        expect(systemPromptRefusal(null)).toBe(SYSTEM_PROMPT_REFUSAL);
        expect(systemPromptRefusal('xx')).toBe(SYSTEM_PROMPT_REFUSAL);
    });
});
