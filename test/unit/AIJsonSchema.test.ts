import { describeSchema, JsonSchema, validateJsonSchema } from '@TenshiJS/ai/json/JsonSchema';
import { extractJson, JsonExtractionError } from '@TenshiJS/ai/json/extractJson';
import { parseStructuredAnswer, retryInstructions, structuredInstructions } from '@TenshiJS/ai/json/StructuredOutput';

const TASK: JsonSchema = {
    type: 'object',
    properties: {
        title: { type: 'string', minLength: 1, maxLength: 10 },
        priority: { type: 'string', enum: ['low', 'high'] },
        due: { type: ['string', 'null'], pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
        tags: { type: 'array', items: { type: 'string' }, maxItems: 2 },
        points: { type: 'integer', minimum: 1, maximum: 5 },
    },
    required: ['title', 'priority'],
    additionalProperties: false,
};

describe('JSON schema validator', () => {
    it('accepts a valid object (null allowed by the type list, integers are numbers)', () => {
        expect(validateJsonSchema({ title: 'Pay', priority: 'low', due: null, tags: ['a'], points: 3 }, TASK)).toEqual([]);
        expect(validateJsonSchema(3, { type: 'number' })).toEqual([]);
        expect(validateJsonSchema('x', {})).toEqual([]);
    });

    it('reports every problem with its path', () => {
        const problems = validateJsonSchema({ title: '', priority: 'urgent', due: '24/11/2026', tags: ['a', 1, 'c'], points: 9, extra: true }, TASK);
        expect(problems).toEqual(expect.arrayContaining([
            '$.title: must have at least 1 characters',
            '$.priority: must be one of "low", "high"',
            '$.due: must match ^\\d{4}-\\d{2}-\\d{2}$',
            '$.tags: must have at most 2 item(s)',
            '$.tags[1]: must be string (it is integer)',
            '$.points: must be <= 5',
            '$.extra: is not allowed',
        ]));
        expect(validateJsonSchema({}, TASK)).toEqual(['$.title: is required', '$.priority: is required']);
        expect(validateJsonSchema('text', TASK)).toEqual(['$: must be object (it is string)']);
        expect(validateJsonSchema(1.5, { type: 'integer' })).toEqual(['$: must be integer (it is number)']);
        expect(validateJsonSchema('abcdefghijkl', { maxLength: 3 })[0]).toContain('at most 3');
        expect(validateJsonSchema([], { type: 'array', minItems: 1 })[0]).toContain('at least 1');
        expect(validateJsonSchema(0, { minimum: 1 })[0]).toContain('>= 1');
        expect(validateJsonSchema('b', { const: 'a' })[0]).toContain('must be "a"');
    });

    it('describes a schema in one line for small models', () => {
        expect(describeSchema(TASK)).toBe('{ title: string, priority: "low" | "high", due?: string | null, tags?: string[], points?: integer }');
        expect(describeSchema({})).toBe('unknown');
        expect(describeSchema({ type: 'array' })).toBe('unknown[]');
    });
});

describe('JSON extraction from model answers', () => {
    it('reads plain JSON, fenced JSON and JSON inside prose', () => {
        expect(extractJson('{"a":1}')).toEqual({ a: 1 });
        expect(extractJson('```json\n{"a": 2}\n```')).toEqual({ a: 2 });
        expect(extractJson('Sure! Here it is: {"a": {"b": "}"}} hope it helps')).toEqual({ a: { b: '}' } });
        expect(extractJson('The list: [1, 2, 3].')).toEqual([1, 2, 3]);
        expect(extractJson('{"quote": "a \\"b\\" c"} trailing')).toEqual({ quote: 'a "b" c' });
    });

    it('fails clearly when there is no JSON', () => {
        expect(() => extractJson('')).toThrow(JsonExtractionError);
        expect(() => extractJson('no json here')).toThrow('no valid JSON');
        expect(() => extractJson('{"open": ')).toThrow(JsonExtractionError);
    });

    it('builds the structured instructions and the retry message', () => {
        expect(structuredInstructions(TASK)).toContain('ONLY with one JSON value');
        expect(structuredInstructions(TASK)).toContain('"additionalProperties":false');
        expect(parseStructuredAnswer('{"title":"x","priority":"low"}', TASK)).toEqual({ ok: true, value: { title: 'x', priority: 'low' } });
        expect(parseStructuredAnswer('nope', TASK)).toEqual({ ok: false, problems: ['The answer has no valid JSON object'] });
        const invalid = parseStructuredAnswer('{"title":"x"}', TASK);
        expect(invalid.ok).toBe(false);
        expect(retryInstructions(['$.priority: is required'])).toContain('- $.priority: is required');
    });
});
