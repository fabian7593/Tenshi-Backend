import ConfigManager from '@TenshiJS/config/ConfigManager';
import { FakeEmbedder } from '@TenshiJS/embeddings/FakeEmbedder';
import { calibrateThresholds, SemanticMatcher, verdictOf } from '@TenshiJS/matching/SemanticMatcher';
import { MappedEmbedder } from '../support/embeddingFixtures';

/*
    The semantic matcher: the three verdicts (covers, partial, missing) with their score and their best
    evidence, by embeddings (an embedder whose vectors the test chooses, and the fake one) and by
    keywords, and the calibration of the thresholds with labelled examples.
*/

const config = ConfigManager.getInstance().getConfig();
const context = { purpose: 'matching:test', userId: 'u1' };

describe('SemanticMatcher by keywords (no embeddings)', () => {
    const { embeddings } = config.MODULES;
    beforeAll(() => { config.MODULES.embeddings = false; });
    afterAll(() => { config.MODULES.embeddings = embeddings; });

    it('is the default while the module embeddings is off, with the thresholds of MATCHER.PROFILES.default', async () => {
        const matcher = new SemanticMatcher();
        expect(matcher.mode).toBe('keywords');
        expect(matcher.thresholds).toEqual({ covers: 0.8, partial: 0.4 });

        const results = await matcher.match(
            ['TypeScript and PostgreSQL', 'Leads a team of engineers', 'Speaks Japanese'],
            ['Five years of TypeScript with PostgreSQL in production', 'Leads two engineers'],
            context);
        expect(results.map(result => result.verdict)).toEqual(['covers', 'partial', 'missing']);
        // typescript + postgresql: both in the first evidence (1.0)
        expect(results[0]).toEqual(expect.objectContaining({ score: 1, evidenceIndex: 0, evidence: 'Five years of TypeScript with PostgreSQL in production' }));
        // leads, team, engineers: two of three in the second evidence (0.67: partial)
        expect(results[1]).toEqual(expect.objectContaining({ evidenceIndex: 1 }));
        expect(results[1].score).toBeCloseTo(2 / 3);
        expect(results[2]).toEqual(expect.objectContaining({ score: 0, evidenceIndex: 0 }));
    });
});

describe('SemanticMatcher by embeddings', () => {
    // Vectors chosen by the test: the cosine of each evidence with the requirement is what it says
    const embedder = new MappedEmbedder('test:mapped', {
        requirement: [1, 0, 0],
        'same thing': [1, 0, 0],
        'close thing': [0.6, 0.8, 0],
        'far thing': [0, 0, 1],
        'opposite thing': [-1, 0, 0],
    }, [0, 1, 0]);

    it('answers covers, partial or missing with the score of the best evidence', async () => {
        const matcher = new SemanticMatcher({ embedder, thresholds: { covers: 0.9, partial: 0.5 } });
        expect(matcher.mode).toBe('embeddings');
        const [covers] = await matcher.match(['requirement'], ['far thing', 'same thing', 'close thing'], context);
        expect(covers).toEqual({ requirement: 'requirement', verdict: 'covers', score: 1, evidence: 'same thing', evidenceIndex: 1 });
        const [partial] = await matcher.match(['requirement'], ['far thing', 'close thing'], context);
        expect(partial).toEqual(expect.objectContaining({ verdict: 'partial', evidenceIndex: 1 }));
        expect(partial.score).toBeCloseTo(0.6);
        const [missing] = await matcher.match(['requirement'], ['far thing', 'opposite thing'], context);
        // A negative similarity counts as 0 (unrelated)
        expect(missing).toEqual(expect.objectContaining({ verdict: 'missing', score: 0 }));
        // The requirements are embedded as questions and the evidence as documents
        expect(embedder.calls.slice(0, 2).map(call => call.purpose)).toEqual(['query', 'document']);
    });

    it('without evidence every requirement is missing (no model call), and no requirement answers nothing', async () => {
        const counting = new FakeEmbedder(8);
        const matcher = new SemanticMatcher({ embedder: counting });
        expect(await matcher.match(['a', 'b'], [], context)).toEqual([
            { requirement: 'a', verdict: 'missing', score: 0, evidence: null, evidenceIndex: null },
            { requirement: 'b', verdict: 'missing', score: 0, evidence: null, evidenceIndex: null },
        ]);
        expect(await matcher.match([], ['x'], context)).toEqual([]);
        expect(counting.calls).toEqual([]);
        // The thresholds of the configuration for the embeddings
        expect(matcher.thresholds).toEqual({ covers: 0.75, partial: 0.5 });
    });

    it('embeds in batches of EMBEDDINGS.BATCH_SIZE and works with the fake embeddings (shared words are near)', async () => {
        const original = config.EMBEDDINGS.BATCH_SIZE;
        config.EMBEDDINGS.BATCH_SIZE = 2;
        try {
            const fake = new FakeEmbedder(256);
            const matcher = new SemanticMatcher({ embedder: fake, thresholds: { covers: 0.99, partial: 0.3 } });
            const results = await matcher.match(['refund policy days'], ['refund policy days', 'refund days', 'office hours', 'weekly menu', 'parking'], context);
            expect(results[0]).toEqual(expect.objectContaining({ verdict: 'covers', evidenceIndex: 0 }));
            expect(fake.calls.map(call => call.texts.length)).toEqual([1, 2, 2, 1]);
        } finally {
            config.EMBEDDINGS.BATCH_SIZE = original;
        }
    });

    it('reads the thresholds of a profile of the configuration (an unknown profile is "default")', () => {
        config.MATCHER.PROFILES.skills = { EMBEDDINGS: { COVERS: 0.85, PARTIAL: 0.6 }, KEYWORDS: { COVERS: 0.9, PARTIAL: 0.5 } };
        try {
            expect(SemanticMatcher.configuredThresholds('embeddings', 'skills')).toEqual({ covers: 0.85, partial: 0.6 });
            expect(SemanticMatcher.configuredThresholds('keywords', 'skills')).toEqual({ covers: 0.9, partial: 0.5 });
            expect(SemanticMatcher.configuredThresholds('keywords', 'nobody')).toEqual({ covers: 0.8, partial: 0.4 });
            expect(new SemanticMatcher({ embedder: null, profile: 'skills' }).thresholds).toEqual({ covers: 0.9, partial: 0.5 });
        } finally {
            delete config.MATCHER.PROFILES.skills;
        }
    });
});

describe('calibrateThresholds', () => {
    it('finds the pair that classifies separable examples without a mistake, between the groups', () => {
        const examples = [
            { score: 0.1, label: 'missing' as const }, { score: 0.2, label: 'missing' as const },
            { score: 0.55, label: 'partial' as const }, { score: 0.6, label: 'partial' as const },
            { score: 0.9, label: 'covers' as const }, { score: 0.95, label: 'covers' as const },
        ];
        const result = calibrateThresholds(examples);
        expect(result).toEqual({ covers: 0.75, partial: 0.375, accuracy: 1, examples: 6 });
        expect(examples.every(example => verdictOf(example.score, result) === example.label)).toBe(true);
    });

    it('keeps the best accuracy when the examples overlap, and handles one label or none', () => {
        const overlapping = calibrateThresholds([
            { score: 0.2, label: 'missing' }, { score: 0.3, label: 'covers' }, { score: 0.4, label: 'missing' },
            { score: 0.8, label: 'covers' }, { score: 0.85, label: 'covers' },
        ]);
        expect(overlapping.accuracy).toBeCloseTo(0.8);
        expect(overlapping.partial).toBeLessThanOrEqual(overlapping.covers);

        // Only "covers": every score is above both thresholds
        expect(calibrateThresholds([{ score: 0.4, label: 'covers' }, { score: 0.7, label: 'covers' }])).toEqual({ covers: 0.4, partial: 0.4, accuracy: 1, examples: 2 });
        // Only "missing": both thresholds just above the highest score
        expect(calibrateThresholds([{ score: 0.3, label: 'missing' }])).toEqual({ covers: 0.301, partial: 0.301, accuracy: 1, examples: 1 });
        expect(calibrateThresholds([])).toEqual({ covers: 1, partial: 1, accuracy: 0, examples: 0 });
        // A threshold never leaves 0..1
        expect(calibrateThresholds([{ score: 1, label: 'missing' }]).covers).toBe(1);
    });

    it('a matcher calibrates with labelled requirements and evidence, and the calibrated thresholds classify them', async () => {
        const embedder = new MappedEmbedder('test:mapped', {
            'needs A': [1, 0], 'has A': [1, 0], 'has almost A': [0.7, 0.71], 'has B': [0, 1],
        }, [0, 1]);
        const matcher = new SemanticMatcher({ embedder });
        const examples = [
            { requirement: 'needs A', evidence: ['has A'], label: 'covers' as const },
            { requirement: 'needs A', evidence: ['has B', 'has almost A'], label: 'partial' as const },
            { requirement: 'needs A', evidence: ['has B'], label: 'missing' as const },
        ];
        const calibrated = await matcher.calibrate(examples, context);
        expect(calibrated.accuracy).toBe(1);
        const tuned = new SemanticMatcher({ embedder, thresholds: calibrated });
        for (const example of examples) {
            expect((await tuned.match([example.requirement], example.evidence, context))[0].verdict).toBe(example.label);
        }
    });
});
