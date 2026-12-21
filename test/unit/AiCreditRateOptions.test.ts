import { rateOptionsOf } from '@TenshiJS/builtin/credits/services/AiCreditRateAdminService';

describe('the providers and models the editor of the rates offers', () => {
    const known = ['ollama', 'anthropic', 'openai'];

    it('puts the configured provider and its models first, then the ones with a rate, then the rest', () => {
        const options = rateOptionsOf(
            [{ provider: 'ollama', model: 'qwen2.5:7b-instruct' }, { provider: 'ollama', model: 'nomic-embed-text' }],
            [{ provider: 'anthropic', model: 'claude-haiku-4-5' }, { provider: 'ollama', model: 'llama3' }],
            known,
        );
        expect(options.map(item => item.provider)).toEqual(['ollama', 'anthropic', 'openai']);
        expect(options[0]).toEqual({ provider: 'ollama', configured: true, models: [
            { model: 'nomic-embed-text', configured: true }, { model: 'qwen2.5:7b-instruct', configured: true }, { model: 'llama3', configured: false },
        ] });
        expect(options[1]).toEqual({ provider: 'anthropic', configured: false, models: [{ model: 'claude-haiku-4-5', configured: false }] });
        expect(options[2]).toEqual({ provider: 'openai', configured: false, models: [] });
    });

    it('never offers "*" (any), and lists a model once even when it is configured and has a rate', () => {
        const options = rateOptionsOf(
            [{ provider: 'ollama', model: 'qwen' }],
            [{ provider: '*', model: '*' }, { provider: 'ollama', model: '*' }, { provider: 'ollama', model: 'qwen' }],
            known,
        );
        expect(options.map(item => item.provider)).not.toContain('*');
        expect(options[0].models).toEqual([{ model: 'qwen', configured: true }]);
    });

    it('keeps a provider that only a rate names (a custom server)', () => {
        expect(rateOptionsOf([], [{ provider: 'my-server', model: 'm1' }], known).map(item => item.provider)).toEqual(['my-server', 'anthropic', 'ollama', 'openai']);
    });
});
